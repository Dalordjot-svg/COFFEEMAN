import { byId, element, button, detail, message, readableJobs } from './ui.js'

const dialog = byId('application')
const form = byId('candidate-form')
const panels = [...form.querySelectorAll('[data-step]')]
const next = byId('continue')
const back = byId('back')
const error = byId('form-error')
const minor = byId('minor-questions')
const controls = form.elements
let service
let jobs = {}
let selection
let policy
let step = 0
let sending = false
let jobsLoaded = false
let jobsError = ''
let online = false
const submitted = new Set()

function setStep(index, focus = true) {
  step = index
  panels.forEach((panel, i) => {
    panel.hidden = i !== index
    panel.disabled = i !== index
  })
  const isMinor = Number(controls.age.value) < 18
  minor.hidden = !isMinor
  controls.parentAware.disabled = !isMinor
  controls.parentConsent.disabled = !isMinor
  byId('step-label').textContent = `Шаг ${index + 1} из ${panels.length}`
  byId('progress').value = index + 1
  back.hidden = index === 0
  next.textContent = index === 2 ? 'Отправить отклик' : 'Далее'
  next.disabled = index === 2 && (!policy || !jobs[selection?.id])
  error.textContent = ''
  if (focus) panels[index].querySelector('legend')?.focus()
}
panels.forEach(panel => { panel.querySelector('legend').tabIndex = -1 })

function openApplication(id) {
  if (!jobs[id] || submitted.has(id)) return
  selection = { id, title: jobs[id].title }
  form.reset()
  controls.phone.setCustomValidity('')
  controls.role.value = selection.title
  byId('selected-job').textContent = `${selection.title} · ${jobs[id].address}`
  byId('success').hidden = true
  form.hidden = false
  setStep(0, false)
  dialog.showModal()
}

function showJobs() {
  const list = byId('job-list')
  const state = byId('jobs-state')
  if (!online) {
    state.hidden = false
    state.textContent = navigator.onLine ? 'Нет соединения с сервером вакансий. Ожидаем подключения…' : 'Нет интернета. Вакансии обновятся после подключения.'
    return
  }
  state.hidden = !jobsError && jobsLoaded && Object.keys(jobs).length > 0
  state.textContent = jobsError || (jobsLoaded ? 'Сейчас открытых вакансий нет. Загляни позже.' : 'Загружаем вакансии…')
  const opened = new Set([...list.querySelectorAll('details[open]')].map(item => item.dataset.id))
  list.replaceChildren()
  for (const [id, job] of Object.entries(jobs)) {
    const card = element('article', undefined, 'job-card')
    const terms = element('dl', undefined, 'job-terms')
    terms.append(detail('Оплата', job.salary), detail('График', job.schedule))
    const extra = element('details')
    extra.dataset.id = id
    extra.open = opened.has(id)
    const description = element('dl')
    description.append(detail('Обязанности', job.duties), detail('Требования', job.requirements))
    extra.append(element('summary', 'Подробнее о вакансии'), description)
    const applied = submitted.has(id)
    const apply = button(applied ? 'Отклик принят' : 'Откликнуться', () => openApplication(id), 'primary')
    apply.disabled = applied
    card.append(element('p', job.address, 'muted'), element('h3', job.title), terms, extra, apply)
    list.append(card)
  }
}

function showPolicy(value) {
  if (policy?.version !== value?.version) controls.consent.checked = false
  policy = value
  byId('policy').hidden = !policy
  byId('operator').textContent = policy ? `Оператор: ${policy.operator}. Контакты: ${policy.contact}.` : ''
  byId('terms').textContent = policy?.terms ?? ''
  byId('policy-state').textContent = policy ? '' : 'Условия пока недоступны. Отправка анкеты временно закрыта.'
  if (!sending && step === 2) next.disabled = !policy || !jobs[selection?.id]
}

function close() {
  if (!sending) dialog.close()
}

byId('close-application').addEventListener('click', close)
byId('finish').addEventListener('click', close)
dialog.addEventListener('cancel', event => { if (sending) event.preventDefault() })
dialog.addEventListener('close', () => {
  form.reset()
  byId('success').hidden = true
  byId('selected-job').textContent = ''
  selection = undefined
})
back.addEventListener('click', () => setStep(step - 1))
controls.phone.addEventListener('input', () => controls.phone.setCustomValidity(''))

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (sending) return
  if (step === 0 && !/^\+?[0-9]{10,15}$/.test(controls.phone.value.replace(/[\s().-]/g, ''))) {
    controls.phone.setCustomValidity('Укажи номер из 10–15 цифр, при необходимости с кодом страны.')
    controls.phone.reportValidity()
    return
  }
  if (step < 2) {
    setStep(step + 1)
    return
  }
  if (!policy || !jobs[selection.id]) return
  const data = { jobId: selection.id, age: Number(controls.age.value), consent: controls.consent.checked, consentVersion: policy.version }
  for (const name of ['name', 'phone', 'city', 'school', 'schedule', 'experience', 'about']) data[name] = controls[name].value
  if (data.age < 18) {
    data.parentAware = controls.parentAware.value
    data.parentConsent = controls.parentConsent.value
  }
  sending = true
  panels[step].disabled = true
  next.disabled = back.disabled = byId('close-application').disabled = true
  next.textContent = 'Отправляем…'
  error.textContent = ''
  try {
    if (!navigator.onLine) throw new Error('offline')
    await service.candidateSession()
    const result = await service.call('recruitmentApply', data)
    if (result.accepted !== true) throw new Error('unconfirmed')
    submitted.add(selection.id)
    form.reset()
    form.hidden = true
    byId('success').hidden = false
    byId('success').focus()
    showJobs()
  } catch (failure) {
    error.textContent = message(failure, 'Не удалось подтвердить отправку. Попробуй ещё раз.')
  } finally {
    sending = false
    panels[step].disabled = false
    next.disabled = !policy || !jobs[selection.id]
    back.disabled = byId('close-application').disabled = false
    next.textContent = 'Отправить отклик'
  }
})

let connectionTimer
function checkConnection(connected) {
  clearTimeout(connectionTimer)
  online = connected
  if (connected) showJobs()
  else connectionTimer = setTimeout(showJobs, 4500)
}

window.addEventListener('offline', () => { online = false; showJobs() })
try {
  service = await import('./firebase.js')
  service.watchConnection(checkConnection)
  service.watch('jobs', value => {
    jobs = readableJobs(value)
    jobsLoaded = true
    jobsError = ''
    showJobs()
    if (selection && !sending && !jobs[selection.id] && !form.hidden) {
      next.disabled = true
      error.textContent = 'Вакансия закрыта. Закрой анкету и выбери другую вакансию.'
    }
  }, failure => {
    jobsError = message(failure, 'Не удалось загрузить вакансии. Обнови страницу позже.')
    showJobs()
  }, true)
  service.watch('settings/public', showPolicy, () => showPolicy(null))
} catch {
  byId('jobs-state').textContent = 'Не удалось подключиться к сервису вакансий. Обнови страницу позже.'
  showPolicy(null)
}
