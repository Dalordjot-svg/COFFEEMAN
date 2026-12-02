import { byId, element, button, detail, message, readableJobs } from './ui.js'

const gate = byId('gate')
const panel = byId('login-panel')
const keypad = byId('keypad')
const loginStatus = byId('login-status')
const studio = byId('studio')
const candidateDialog = byId('candidate-dialog')
const jobDialog = byId('job-dialog')
const statusForm = byId('status-form')
const interviewForm = byId('interview-form')
const commentForm = byId('comment-form')
const jobForm = byId('job-form')
const policyForm = byId('policy-form')
const statuses = { new: 'Новая', review: 'На рассмотрении', interview: 'Собеседование', training: 'Допуск к обучению', rejected: 'Отклонена' }
const formats = { 'in-person': 'Очно', online: 'Онлайн', phone: 'По телефону' }
const pages = { home: 'Главная', candidates: 'Кандидаты', interviews: 'Собеседования', training: 'Обучение',
  jobs: 'Вакансии', archive: 'Архив', settings: 'Настройки' }
const idleMs = 15 * 60_000
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' })
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const listeners = []
const indicators = [...byId('indicators').children]
let service
let pin = ''
let phase = 'ready'
let waitUntil = 0
let page = 'home'
let role
let applications = {}
let jobs = {}
let selectedId
let editedJob
let loadedApplications = false
let loadedJobs = false
let lastActivity = 0
let refreshedActivity = 0
let expires = 0
let absolute = 0
let sessionClock
let sessionGeneration = 0
let refreshing = false
let clearing
let connected = false

function loginPhase(next, text = '', icon = '') {
  phase = next
  panel.dataset.phase = next
  keypad.inert = next !== 'ready'
  byId('login-effect').textContent = icon
  loginStatus.textContent = text
}

function showPin() {
  indicators.forEach((item, index) => item.classList.toggle('filled', index < pin.length))
  byId('indicators').setAttribute('aria-label', `Введено ${pin.length} из 6 цифр`)
}

async function enterKey(key) {
  if (phase !== 'ready' || gate.hidden) return
  if (Date.now() < waitUntil) {
    loginStatus.textContent = `Слишком много попыток. Повторите через ${Math.ceil((waitUntil - Date.now()) / 1000)} сек.`
    return
  }
  if (key === 'delete') pin = pin.slice(0, -1)
  else pin += key
  showPin()
  if (pin.length !== 6) return

  const attempt = pin
  pin = ''
  loginPhase('checking', 'Проверяем код…')
  try {
    if (!navigator.onLine) throw new Error('offline')
    service ??= await import('./firebase.js')
    const [result] = await Promise.all([service.call('recruitmentLogin', { pin: attempt }), delay(260)])
    const access = await service.hrSignIn(result.token)
    if (!['recruiter', 'manager'].includes(access)) throw new Error('missing-role')
    expires = result.expires
    absolute = result.absolute
    loginPhase('success', 'Вход подтверждён', '✓')
    await delay(480)
    gate.classList.add('fade')
    await delay(260)
    gate.hidden = true
    startStudio(access)
  } catch (error) {
    await service?.clearSession().catch(() => {})
    if (error.code === 'functions/resource-exhausted') {
      waitUntil = Date.now() + (Number(error.details?.retryAfter) || 60) * 1000
    }
    const text = error.code === 'functions/permission-denied' ? 'Неверный код доступа' :
      message(error, 'Сервис входа недоступен. Повторите попытку позже.')
    loginPhase('failed', text, '!')
    await delay(450)
    showPin()
    loginPhase('ready', text)
    keypad.querySelector('button').focus({ preventScroll: true })
  }
}

keypad.addEventListener('click', event => {
  const key = event.target.closest('[data-key]')?.dataset.key
  if (key) void enterKey(key)
})
document.addEventListener('keydown', event => {
  if (gate.hidden || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return
  if (/^\d$/.test(event.key) || event.key === 'Backspace') {
    event.preventDefault()
    void enterKey(event.key === 'Backspace' ? 'delete' : event.key)
  }
})

function notify(text = '') {
  byId('studio-status').textContent = text
  byId('studio-status').hidden = !text
}

function connectionLabel() {
  byId('connection').textContent = connected ? 'Данные онлайн' : 'Нет соединения'
  byId('connection').classList.toggle('connected', connected)
}

function startStudio(access) {
  role = access
  studio.hidden = false
  lastActivity = refreshedActivity = Date.now()
  byId('new-job').hidden = role !== 'manager'
  policyForm.hidden = role !== 'manager'
  byId('access-role').textContent = role === 'manager' ? 'Доступ менеджера HR' : 'Доступ рекрутера'
  showPage('home', true)
  const watchFailed = error => {
    if (error.code?.toUpperCase() === 'PERMISSION_DENIED') void lock('Сеанс завершён. Введите код доступа.')
    else notify('Ошибка синхронизации. Проверьте подключение.')
  }
  listeners.push(service.watchConnection(value => { connected = value; connectionLabel() }))
  listeners.push(service.watch('applications', data => {
    applications = Object.fromEntries(Object.entries(data ?? {}).filter(([, record]) => typeof record?.name === 'string')
      .map(([id, record]) => [id, readableCandidate(record)]))
    loadedApplications = true
    renderPage()
    if (selectedId) syncCandidate()
  }, watchFailed))
  listeners.push(service.watch('jobs', data => {
    jobs = readableJobs(data)
    loadedJobs = true
    renderPage()
  }, watchFailed))
  if (role === 'manager') listeners.push(service.watch('settings/public', data => {
    if (policyForm.matches(':focus-within')) return
    for (const name of ['operator', 'contact', 'terms']) policyForm.elements[name].value = data?.[name] ?? ''
  }, watchFailed))
  sessionClock = setInterval(checkSession, 1000)
  for (const event of ['pointerdown', 'keydown', 'touchstart']) {
    document.addEventListener(event, markActivity, { passive: true })
  }
  document.addEventListener('visibilitychange', checkSession)
}

function markActivity() {
  if (Date.now() - lastActivity >= idleMs) {
    void lock('Сеанс заблокирован из-за бездействия.')
    return
  }
  lastActivity = Date.now()
}

async function checkSession() {
  if (studio.hidden) return
  const now = Date.now()
  if (now >= expires || now >= absolute || now - lastActivity >= idleMs) {
    void lock('Сеанс заблокирован. Введите код доступа.')
    return
  }
  if (refreshing || !connected || lastActivity <= refreshedActivity || now - refreshedActivity < 45_000) return
  const generation = sessionGeneration
  refreshing = true
  const activity = lastActivity
  try {
    const result = await service.call('recruitmentSession', { action: 'refresh' })
    if (generation === sessionGeneration) {
      expires = result.expires
      refreshedActivity = activity
    }
  } catch (error) {
    if (generation === sessionGeneration && error.code === 'functions/unauthenticated') void lock('Сеанс завершён. Введите код доступа.')
  } finally {
    if (generation === sessionGeneration) refreshing = false
  }
}

async function lock(text) {
  if (clearing || studio.hidden) return
  sessionGeneration += 1
  studio.hidden = true
  clearInterval(sessionClock)
  document.removeEventListener('visibilitychange', checkSession)
  for (const event of ['pointerdown', 'keydown', 'touchstart']) document.removeEventListener(event, markActivity)
  listeners.splice(0).forEach(stop => stop())
  candidateDialog.close()
  jobDialog.close()
  selectedId = editedJob = undefined
  for (const form of [statusForm, interviewForm, commentForm, jobForm, policyForm]) form.reset()
  for (const id of ['profile', 'comments', 'candidate-title', 'current-interview', 'printout', 'stats', 'recent',
    'candidates-list', 'interviews-list', 'training-list', 'archive-list', 'hr-job-list', 'candidate-result',
    'job-result', 'policy-result']) byId(id).replaceChildren()
  byId('search').value = byId('filter').value = ''
  applications = {}
  jobs = {}
  loadedApplications = loadedJobs = refreshing = connected = false
  connectionLabel()
  role = undefined
  notify()
  gate.hidden = false
  gate.classList.remove('fade')
  loginPhase('checking', 'Завершаем сеанс…')
  showPin()
  clearing = (async () => {
    try {
      if (navigator.onLine) await Promise.race([service.call('recruitmentSession', { action: 'logout' }), delay(3000)])
    } catch {
      // Local credentials and rendered data are cleared even if the server is unreachable.
    } finally {
      await service.clearSession().catch(() => {})
    }
  })()
  await clearing
  clearing = undefined
  loginPhase('ready', text)
  keypad.querySelector('button').focus({ preventScroll: true })
}

byId('logout').addEventListener('click', () => void lock('Вы вышли из HR Studio.'))
byId('studio-nav').addEventListener('click', event => {
  const target = event.target.closest('[data-page]')
  if (target) showPage(target.dataset.page, true)
})
byId('search').addEventListener('input', renderPage)
byId('filter').addEventListener('change', renderPage)

function option(value, label) { return new Option(label, value) }
byId('filter').append(option('', 'Все статусы'))
for (const [key, label] of Object.entries(statuses)) {
  byId('filter').append(option(key, label))
  statusForm.elements.status.append(option(key, label))
}

function showPage(name, focus) {
  page = name
  byId('page-title').textContent = pages[name]
  for (const control of byId('studio-nav').querySelectorAll('[data-page]')) {
    if (control.dataset.page === name) control.setAttribute('aria-current', 'page')
    else control.removeAttribute('aria-current')
  }
  for (const key of Object.keys(pages)) byId(`${key}-panel`).hidden = key !== name
  notify()
  renderPage()
  if (focus) byId('page-title').focus()
}

function readableCandidate(record) {
  const legacyStatuses = { 'Новая': 'new', 'Собеседование назначено': 'interview',
    'Допущена к обучению': 'training', 'Одобрена': 'training', 'Отклонена': 'rejected' }
  const parseDate = value => typeof value === 'number' ? value : Date.parse(value)
  let interview = record.interview
  if (interview?.scheduledAt && !interview.at) {
    const legacyFormats = { 'Очно': 'in-person', 'Видеозвонок': 'online', 'По телефону': 'phone' }
    interview = { at: parseDate(interview.scheduledAt), format: legacyFormats[interview.format],
      place: interview.details, timezone }
  }
  return { ...record, interview, phone: record.phone ?? record.contact, age: Number(record.age),
    createdAt: parseDate(record.createdAtServer ?? record.createdAt),
    status: statuses[record.status] ? record.status : legacyStatuses[record.status] ?? 'new' }
}

function formattedDate(value) {
  return Number.isFinite(value) ? dateFormat.format(value) : ''
}

function interviewLabel(interview) {
  if (!Number.isFinite(interview?.at)) return 'Собеседование пока не назначено'
  const formatter = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short', timeZone: interview.timezone })
  return `${formatter.format(interview.at)} (${interview.timezone}) · ${formats[interview.format]} · ${interview.place}`
}

function renderCandidates(container, records, empty) {
  container.replaceChildren()
  if (!loadedApplications || !records.length) {
    container.append(element('p', loadedApplications ? empty : 'Загружаем анкеты…', 'notice'))
    return
  }
  for (const [id, candidate] of records) {
    const card = element('article', undefined, 'record')
    const copy = element('div')
    copy.append(element('h3', candidate.name), element('p', [candidate.role, candidate.city].filter(Boolean).join(' · '), 'muted'))
    if (page === 'interviews') copy.append(element('p', interviewLabel(candidate.interview), 'muted'))
    else copy.append(element('p', formattedDate(candidate.createdAt), 'muted'))
    const actions = element('div', undefined, 'record-actions')
    const open = button('Открыть анкету', () => openCandidate(id))
    open.setAttribute('aria-label', `Открыть анкету: ${candidate.name}`)
    actions.append(element('span', statuses[candidate.status] ?? 'Без статуса', `badge status-${candidate.status}`), open)
    card.append(copy, actions)
    container.append(card)
  }
}

function renderPage() {
  if (studio.hidden) return
  const entries = Object.entries(applications).sort(([, a], [, b]) => b.createdAt - a.createdAt)
  const active = entries.filter(([, item]) => !item.archived)
  if (page === 'home') {
    const stats = [
      ['Всего кандидатов', entries.length], ['Новые заявки', active.filter(([, x]) => x.status === 'new').length],
      ['Назначенные собеседования', active.filter(([, x]) => x.status === 'interview').length],
      ['Допущены к обучению', active.filter(([, x]) => x.status === 'training').length],
      ['Отклонённые кандидаты', entries.filter(([, x]) => x.status === 'rejected').length],
      ['Активные вакансии', Object.values(jobs).filter(x => x.published).length],
    ]
    byId('stats').replaceChildren(...stats.map(([label, count], index) => {
      const tile = element('div', undefined, 'stat')
      tile.append(element('strong', (index === 5 ? loadedJobs : loadedApplications) ? count : '—'), element('span', label))
      return tile
    }))
    renderCandidates(byId('recent'), active.slice(0, 5), 'Новых анкет пока нет.')
  } else if (page === 'candidates') {
    const term = byId('search').value.trim().toLocaleLowerCase('ru')
    const digits = term.replace(/\D/g, '')
    const filter = byId('filter').value
    const records = active.filter(([, candidate]) => (!filter || candidate.status === filter) &&
      ([candidate.name, candidate.phone, candidate.city, candidate.role].some(text => text?.toLocaleLowerCase('ru').includes(term)) ||
        (digits.length > 3 && /^[+\d() .-]+$/.test(term) && candidate.phone?.includes(digits))))
    renderCandidates(byId('candidates-list'), records, 'Анкеты по этому запросу не найдены.')
  } else if (page === 'interviews') {
    const scheduled = active.filter(([, x]) => x.status === 'interview' && x.interview)
      .sort(([, a], [, b]) => a.interview.at - b.interview.at)
    renderCandidates(byId('interviews-list'), scheduled, 'Собеседования пока не назначены.')
  } else if (page === 'training') {
    renderCandidates(byId('training-list'), active.filter(([, x]) => x.status === 'training'), 'Кандидатов на обучении пока нет.')
  } else if (page === 'archive') {
    renderCandidates(byId('archive-list'), entries.filter(([, x]) => x.archived), 'Архив пуст.')
  } else if (page === 'jobs') renderJobs()
}

function profileFields(candidate) {
  const items = [
    ['Должность', candidate.role], ['Возраст', candidate.age], ['Телефон', candidate.phone], ['Город', candidate.city],
    ['Место учёбы', candidate.school], ['Удобный график', candidate.schedule], ['Опыт работы', candidate.experience],
    ['О себе', candidate.about], ['Статус', statuses[candidate.status]], ['Анкета получена', formattedDate(candidate.createdAt)],
    ['Согласие получено', formattedDate(candidate.consentAt)], ['Версия условий', candidate.consentVersion],
  ]
  if (candidate.age < 18 && candidate.parentAware) items.push(['Родитель осведомлён', candidate.parentAware === 'yes' ? 'Да' : 'Пока нет'],
    ['Согласие родителя', candidate.parentConsent === 'ready' ? 'Готов обсудить' : 'Нужна консультация HR'])
  if (candidate.parent) items.push(['Позиция родителя', candidate.parent])
  return items
}

function syncCandidate() {
  const candidate = applications[selectedId]
  if (!candidate) {
    candidateDialog.close()
    return
  }
  byId('candidate-title').textContent = candidate.name
  byId('profile').replaceChildren(...profileFields(candidate).map(([label, value]) => detail(label, value)))
  byId('archive-action').textContent = candidate.archived ? 'Вернуть из архива' : 'Архивировать'
  statusForm.elements.status.querySelector('option[value="interview"]').disabled = !candidate.interview
  if (!statusForm.matches(':focus-within')) statusForm.elements.status.value = candidate.status
  byId('current-interview').textContent = interviewLabel(candidate.interview)
  const comments = Object.values(candidate.comments ?? {}).sort((a, b) => a.at - b.at)
  byId('comments').replaceChildren(...comments.map(entry => {
    const block = element('div', undefined, 'comment')
    block.append(element('p', entry.text, 'preserve'), element('small', `${formattedDate(entry.at)} · ${String(entry.actor ?? '').replace(/^recruitment_/, '')}`))
    return block
  }))
}

function openCandidate(id) {
  selectedId = id
  statusForm.reset()
  interviewForm.reset()
  commentForm.reset()
  byId('candidate-result').textContent = ''
  const candidate = applications[id]
  statusForm.elements.status.value = candidate.status
  if (Number.isFinite(candidate.interview?.at)) {
    const newDate = new Date(candidate.interview.at)
    const local = new Date(newDate.getTime() - newDate.getTimezoneOffset() * 60_000).toISOString()
    interviewForm.elements.date.value = local.slice(0, 10)
    interviewForm.elements.time.value = local.slice(11, 16)
    interviewForm.elements.format.value = candidate.interview.format
    interviewForm.elements.place.value = candidate.interview.place
  }
  byId('interview-timezone').textContent = `Часовой пояс устройства: ${timezone}`
  syncCandidate()
  candidateDialog.showModal()
}

async function manage(control, output, action, target, payload, done) {
  if (control.disabled || studio.hidden) return
  control.disabled = true
  const generation = sessionGeneration
  const dialog = control.closest('dialog')
  output.textContent = 'Сохраняем…'
  try {
    await service.call('recruitmentManage', { action, target: target ?? null, payload })
    if (generation === sessionGeneration && (!dialog || dialog.open)) {
      output.textContent = 'Сохранено'
      done?.()
    }
  } catch (error) {
    if (generation === sessionGeneration) {
      output.textContent = message(error, 'Изменения не подтверждены. Проверьте подключение и повторите.')
      if (error.code === 'functions/unauthenticated') void lock('Сеанс завершён. Введите код доступа.')
    }
  } finally {
    control.disabled = false
  }
}

statusForm.addEventListener('submit', event => {
  event.preventDefault()
  void manage(event.submitter, byId('candidate-result'), 'status', selectedId, { status: statusForm.elements.status.value })
})
interviewForm.addEventListener('submit', event => {
  event.preventDefault()
  const { date, time, format, place } = Object.fromEntries(new FormData(interviewForm))
  const at = new Date(`${date}T${time}`).getTime()
  if (!Number.isFinite(at) || at <= Date.now()) {
    byId('candidate-result').textContent = 'Выберите дату и время в будущем.'
    return
  }
  void manage(event.submitter, byId('candidate-result'), 'interview', selectedId, { at, place, format, timezone })
})
commentForm.addEventListener('submit', event => {
  event.preventDefault()
  void manage(event.submitter, byId('candidate-result'), 'comment', selectedId, { text: commentForm.elements.text.value }, () => commentForm.reset())
})
byId('archive-action').addEventListener('click', event => {
  void manage(event.currentTarget, byId('candidate-result'), 'archive', selectedId, { archived: !applications[selectedId].archived })
})
byId('print-action').addEventListener('click', () => {
  const candidate = applications[selectedId]
  const fields = element('dl')
  fields.append(...profileFields(candidate).map(([label, value]) => detail(label, value)))
  if (candidate.interview) fields.append(detail('Собеседование', interviewLabel(candidate.interview)))
  byId('printout').replaceChildren(element('p', 'Coffeeman · HR Studio'), element('h1', candidate.name), fields)
  window.print()
})
window.addEventListener('afterprint', () => byId('printout').replaceChildren())

function renderJobs() {
  const list = byId('hr-job-list')
  list.replaceChildren()
  if (!loadedJobs || !Object.keys(jobs).length) {
    list.append(element('p', loadedJobs ? 'Пока нет вакансий.' : 'Загружаем вакансии…', 'notice'))
    return
  }
  for (const [id, job] of Object.entries(jobs)) {
    const card = element('article', undefined, 'record')
    const copy = element('div')
    const extra = element('details')
    const fields = element('dl')
    fields.append(detail('Оплата', job.salary), detail('График', job.schedule), detail('Обязанности', job.duties), detail('Требования', job.requirements))
    extra.append(element('summary', 'Подробнее'), fields)
    copy.append(element('h3', job.title), element('p', job.address, 'muted'), extra)
    const actions = element('div', undefined, 'record-actions')
    actions.append(element('span', job.published ? 'Опубликована' : 'Закрыта', `badge ${job.published ? 'status-training' : ''}`))
    if (role === 'manager') {
      actions.append(button('Редактировать', () => openJob(id)))
      actions.append(button(job.published ? 'Закрыть' : 'Опубликовать', event => {
        const output = byId('studio-status')
        output.hidden = false
        void manage(event.currentTarget, output, 'publish', id, { published: !job.published })
      }, job.published ? 'secondary' : 'primary'))
    }
    card.append(copy, actions)
    list.append(card)
  }
}

function openJob(id) {
  editedJob = id
  jobForm.reset()
  byId('job-result').textContent = ''
  byId('job-title').textContent = id ? 'Редактировать вакансию' : 'Новая вакансия'
  if (id) for (const name of ['title', 'salary', 'schedule', 'address', 'requirements', 'duties']) {
    jobForm.elements[name].value = jobs[id][name] ?? ''
  }
  jobDialog.showModal()
}

byId('new-job').addEventListener('click', () => openJob())
jobForm.addEventListener('submit', event => {
  event.preventDefault()
  void manage(event.submitter, byId('job-result'), 'job', editedJob, Object.fromEntries(new FormData(jobForm)), () => jobDialog.close())
})
policyForm.addEventListener('submit', event => {
  event.preventDefault()
  void manage(event.submitter, byId('policy-result'), 'policy', null, Object.fromEntries(new FormData(policyForm)))
})
for (const dialog of [candidateDialog, jobDialog]) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close())
}
candidateDialog.addEventListener('close', () => {
  selectedId = undefined
  for (const form of [statusForm, interviewForm, commentForm]) form.reset()
  for (const id of ['profile', 'comments', 'candidate-title', 'current-interview', 'printout']) byId(id).replaceChildren()
})
jobDialog.addEventListener('close', () => { editedJob = undefined; jobForm.reset() })
