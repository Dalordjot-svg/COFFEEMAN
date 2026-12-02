import { createHash, createHmac, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getDatabaseWithUrl, ServerValue } from 'firebase-admin/database'
import { defineSecret } from 'firebase-functions/params'
import { onCall, HttpsError } from 'firebase-functions/v2/https'

initializeApp()
const credentials = defineSecret('RECRUITMENT_HR_KEYS')
const dedupKey = defineSecret('RECRUITMENT_DEDUP_KEY')
const options = {
  region: 'us-central1', timeoutSeconds: 30, maxInstances: 10, concurrency: 12,
  serviceAccount: 'coffeeman-recruitment@bonoid-2c468.iam.gserviceaccount.com',
}
const idleMs = 15 * 60_000
const sessionMs = 8 * 60 * 60_000
const dayMs = 24 * 60 * 60_000
const idPattern = /^[-_a-zA-Z0-9]{20,64}$/
const statuses = ['new', 'review', 'interview', 'training', 'rejected']
const roles = ['recruiter', 'manager']
const derive = promisify(scrypt)

function root() {
  const emulator = process.env.FUNCTIONS_EMULATOR === 'true'
  if (emulator && !process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
    throw new HttpsError('failed-precondition', 'Запустите эмулятор Realtime Database')
  }
  const namespace = emulator ? `${process.env.GCLOUD_PROJECT}-default-rtdb` : 'bonoid-2c468-default-rtdb'
  return getDatabaseWithUrl(`https://${namespace}.firebaseio.com`).ref('vacancies')
}

function invalid() {
  throw new HttpsError('invalid-argument', 'Проверьте заполнение полей')
}

function fields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) invalid()
  return input
}

function value(input, max, min = 1) {
  if (typeof input !== 'string') invalid()
  const clean = input.trim()
  if (clean.length < min || clean.length > max) invalid()
  return clean
}

function id(input) {
  if (typeof input !== 'string' || !idPattern.test(input)) invalid()
  return input
}

async function quota(ref, limit, interval) {
  const now = Date.now()
  const result = await ref.transaction(previous => {
    if (!previous || previous.until <= now) return { count: 1, until: now + interval }
    if (previous.count >= limit) return
    return { ...previous, count: previous.count + 1 }
  })
  if (!result.committed) {
    throw new HttpsError('resource-exhausted', 'Слишком много попыток', {
      retryAfter: Math.max(1, Math.ceil(((result.snapshot.val()?.until ?? now + interval) - now) / 1000)),
    })
  }
  return result.snapshot.child('until').val()
}

function callerBucket(request) {
  const ip = request.rawRequest.ip || 'unknown'
  return createHash('sha256').update(ip).digest('hex').slice(0, 2)
}

export const recruitmentLogin = onCall({ ...options, secrets: [credentials] }, async request => {
  const { pin } = fields(request.data, ['pin'])
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) invalid()
  const db = root()
  const keys = JSON.parse(credentials.value())
  const epoch = (await db.child('settings/keyVersion').get()).val()
  if (typeof epoch !== 'string' || epoch !== keys.version || !keys.users?.length) {
    throw new HttpsError('failed-precondition', 'Доступ HR пока не настроен')
  }

  await quota(db.child(`rateLimits/login/${callerBucket(request)}`), 6, idleMs)
  const global = db.child('rateLimits/loginGlobal')
  const windowEnd = await quota(global, 40, dayMs)
  let employee
  for (const user of keys.users) {
    const expected = Buffer.from(user.hash, 'hex')
    const actual = await derive(pin, Buffer.from(user.salt, 'hex'), 64)
    if (expected.length === actual.length && timingSafeEqual(actual, expected)) employee = user
  }
  if (!employee) throw new HttpsError('permission-denied', 'Неверный код доступа')
  await global.transaction(current => {
    if (current === null) return null
    if (current.until !== windowEnd) return
    return { ...current, count: Math.max(0, current.count - 1) }
  })

  const uid = `recruitment_${employee.id}`
  const session = randomUUID()
  const now = Date.now()
  const absolute = now + sessionMs
  const expires = now + idleMs
  await db.child(`hrUsers/${uid}/sessions`).transaction(current => {
    const active = Object.fromEntries(Object.entries(current ?? {}).filter(([, record]) => record.expires > now && record.version === epoch))
    return { ...active, [session]: { role: employee.role, version: epoch, expires, absolute } }
  })
  const token = await getAuth().createCustomToken(uid, { recruitmentSession: session, recruitmentRole: employee.role })
  return { token, expires, absolute }
})

async function authority(request, db) {
  const uid = request.auth?.uid
  const session = request.auth?.token.recruitmentSession
  const role = request.auth?.token.recruitmentRole
  if (!uid?.startsWith('recruitment_') || !idPattern.test(session ?? '') || !roles.includes(role)) {
    throw new HttpsError('unauthenticated', 'Войдите в HR Studio')
  }
  const ref = db.child(`hrUsers/${uid}/sessions/${session}`)
  const [record, version] = await Promise.all([ref.get(), db.child('settings/keyVersion').get()])
  const access = record.val()
  if (!access || access.role !== role || access.version !== version.val() ||
      access.expires <= Date.now() || access.absolute <= Date.now()) {
    throw new HttpsError('unauthenticated', 'Сеанс завершён. Войдите снова')
  }
  return { ref, uid, role, access }
}

export const recruitmentSession = onCall(options, async request => {
  const { action } = fields(request.data, ['action'])
  if (!['refresh', 'logout'].includes(action)) invalid()
  const db = root()
  const { ref, access } = await authority(request, db)
  if (action === 'logout') {
    await ref.remove()
    return {}
  }
  const result = await ref.transaction(current => {
    const now = Date.now()
    // The initial local cache can be empty. A null proposal triggers the server's version check.
    if (current === null) return null
    if (current.expires <= now || current.version !== access.version) return
    return { ...current, expires: Math.min(now + idleMs, current.absolute) }
  }, undefined, false)
  if (!result.committed || !result.snapshot.exists()) throw new HttpsError('unauthenticated', 'Сеанс завершён')
  return { expires: result.snapshot.child('expires').val(), absolute: access.absolute }
})

export const recruitmentApply = onCall({ ...options, secrets: [dedupKey] }, async request => {
  if (request.auth?.token.firebase?.sign_in_provider !== 'anonymous') {
    throw new HttpsError('unauthenticated', 'Обновите страницу и повторите отправку')
  }
  const data = fields(request.data, ['jobId', 'name', 'age', 'phone', 'city', 'school', 'schedule', 'experience',
    'about', 'consent', 'consentVersion', 'parentAware', 'parentConsent'])
  const jobId = id(data.jobId)
  const age = data.age
  const phone = value(data.phone, 30).replace(/[\s().-]/g, '')
  if (data.consent !== true || !Number.isInteger(age) || age < 14 || age > 100 || !/^\+?[0-9]{10,15}$/.test(phone)) invalid()
  const digits = phone.replace(/^\+/, '').replace(/^8(?=\d{10}$)/, '7')
  const profile = {
    name: value(data.name, 100, 2), age, phone: `+${digits}`, city: value(data.city, 100, 2),
    school: value(data.school, 160, 0), schedule: value(data.schedule, 500),
    experience: value(data.experience, 1600), about: value(data.about, 1600, 0),
    consentVersion: value(data.consentVersion, 64),
  }
  if (age < 18) {
    if (!['yes', 'no'].includes(data.parentAware) || !['ready', 'discuss'].includes(data.parentConsent)) invalid()
    Object.assign(profile, { parentAware: data.parentAware, parentConsent: data.parentConsent })
  } else if ('parentAware' in data || 'parentConsent' in data) invalid()

  const db = root()
  const key = dedupKey.value().trim()
  if (!/^[a-f0-9]{64}$/.test(key)) throw new HttpsError('failed-precondition', 'Приём анкет пока не настроен')
  const applicationId = createHmac('sha256', key).update(`${jobId}:${digits}`).digest('hex')
  const application = db.child(`applications/${applicationId}`)
  await quota(db.child(`rateLimits/apply/${callerBucket(request)}`), 40, idleMs)
  const [job, policy] = await Promise.all([db.child(`jobs/${jobId}`).get(), db.child('settings/public').get()])
  if (job.child('published').val() !== true) throw new HttpsError('failed-precondition', 'Вакансия закрыта. Выберите другую')
  if (!policy.exists() || profile.consentVersion !== policy.child('version').val()) {
    throw new HttpsError('failed-precondition', 'Условия обработки данных изменились. Проверьте согласие и повторите отправку')
  }
  await application.transaction(current => current ?? {
    ...profile, jobId, role: job.child('title').val(), status: 'new', archived: false,
    consentAt: ServerValue.TIMESTAMP, createdAt: ServerValue.TIMESTAMP, updatedAt: ServerValue.TIMESTAMP,
  })
  return { accepted: true }
})

export const recruitmentManage = onCall(options, async request => {
  const { action, target, payload } = fields(request.data, ['action', 'target', 'payload'])
  const db = root()
  const { uid, role } = await authority(request, db)
  const changes = {}
  let entity = null

  if (action === 'policy' || action === 'job' || action === 'publish') {
    if (role !== 'manager') throw new HttpsError('permission-denied', 'Нужны права менеджера HR')
  }
  if (action === 'policy') {
    const data = fields(payload, ['operator', 'contact', 'terms'])
    const policy = {
      operator: value(data.operator, 200), contact: value(data.contact, 200),
      terms: value(data.terms, 3500), version: randomUUID(),
    }
    changes['settings/public'] = policy
    changes[`settings/policyHistory/${policy.version}`] = { ...policy, publishedAt: ServerValue.TIMESTAMP, publishedBy: uid }
  } else if (action === 'job') {
    const data = fields(payload, ['title', 'salary', 'schedule', 'requirements', 'duties', 'address'])
    const job = { title: value(data.title, 120), salary: value(data.salary, 120), schedule: value(data.schedule, 200),
      requirements: value(data.requirements, 2500), duties: value(data.duties, 2500), address: value(data.address, 200) }
    const ref = target ? db.child(`jobs/${id(target)}`) : db.child('jobs').push()
    entity = ref.key
    if (target && !(await ref.get()).exists()) throw new HttpsError('not-found', 'Вакансия не найдена')
    for (const [key, entry] of Object.entries(job)) changes[`jobs/${entity}/${key}`] = entry
    changes[`jobs/${entity}/updatedAt`] = ServerValue.TIMESTAMP
    if (!target) changes[`jobs/${entity}/published`] = false
  } else if (action === 'publish') {
    entity = id(target)
    const { published } = fields(payload, ['published'])
    if (typeof published !== 'boolean') invalid()
    if (!(await db.child(`jobs/${entity}`).get()).exists()) throw new HttpsError('not-found', 'Вакансия не найдена')
    changes[`jobs/${entity}/published`] = published
    changes[`jobs/${entity}/updatedAt`] = ServerValue.TIMESTAMP
  } else if (['status', 'archive', 'interview', 'comment'].includes(action)) {
    entity = id(target)
    const path = `applications/${entity}`
    const candidate = await db.child(path).get()
    if (!candidate.exists()) throw new HttpsError('not-found', 'Анкета не найдена')
    changes[`${path}/updatedAt`] = ServerValue.TIMESTAMP
    if (action === 'status') {
      const { status } = fields(payload, ['status'])
      if (!statuses.includes(status) || (status === 'interview' && !candidate.child('interview').exists())) invalid()
      changes[`${path}/status`] = status
    } else if (action === 'archive') {
      const { archived } = fields(payload, ['archived'])
      if (typeof archived !== 'boolean') invalid()
      changes[`${path}/archived`] = archived
    } else if (action === 'interview') {
      const data = fields(payload, ['at', 'place', 'format', 'timezone'])
      if (!Number.isSafeInteger(data.at) || data.at < Date.now() || data.at > Date.now() + 366 * 86400_000 ||
          !['in-person', 'online', 'phone'].includes(data.format)) invalid()
      const timezone = value(data.timezone, 100)
      try { new Intl.DateTimeFormat('ru', { timeZone: timezone }).format(data.at) } catch { invalid() }
      changes[`${path}/interview`] = { at: data.at, place: value(data.place, 350), format: data.format, timezone }
      changes[`${path}/status`] = 'interview'
    } else {
      const { text } = fields(payload, ['text'])
      const key = db.child(`${path}/comments`).push().key
      changes[`${path}/comments/${key}`] = { text: value(text, 1600), actor: uid, at: ServerValue.TIMESTAMP }
    }
  } else invalid()

  const auditId = db.child('auditLogs').push().key
  changes[`auditLogs/${auditId}`] = { action, actor: uid, target: entity, at: ServerValue.TIMESTAMP }
  await db.update(changes)
  return { id: entity }
})
