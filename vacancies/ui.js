export const byId = id => document.getElementById(id)

export function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

export function button(text, action, className = 'secondary') {
  const node = element('button', text, className)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

export function message(error, fallback) {
  if (!navigator.onLine || error?.code === 'auth/network-request-failed') return 'Нет подключения к интернету. Проверьте сеть и повторите попытку.'
  if (['functions/invalid-argument', 'functions/failed-precondition', 'functions/permission-denied',
    'functions/unauthenticated', 'functions/not-found'].includes(error?.code)) return error.message
  if (error?.code === 'functions/resource-exhausted') return 'Слишком много попыток. Повторите позже.'
  return fallback
}

export function detail(label, value) {
  const block = element('div', undefined, 'detail')
  block.append(element('dt', label), element('dd', value || '—'))
  return block
}

export function readableJobs(data) {
  return Object.fromEntries(Object.entries(data ?? {})
    .filter(([, job]) => typeof job?.title === 'string')
    .map(([id, job]) => [id, { ...job, duties: job.duties ?? job.description ?? '' }]))
}
