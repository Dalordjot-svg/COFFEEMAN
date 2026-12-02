import { readFileSync, writeFileSync } from 'node:fs'

const [source, destination] = process.argv.slice(2)
if (!source || !destination || source === destination) {
  throw new Error('Укажите отдельные файлы существующих и объединённых правил')
}
const live = JSON.parse(readFileSync(source, 'utf8'))
const recruitment = JSON.parse(readFileSync(new URL('../vacancies/database.rules.json', import.meta.url)))
if (!live.rules || typeof live.rules !== 'object' || Array.isArray(live.rules)) {
  throw new Error('Ожидается экспорт правил Realtime Database с ключом rules')
}
for (const key of ['.read', '.write']) {
  if (live.rules[key] !== undefined && live.rules[key] !== false) {
    throw new Error(`Проверьте корневое правило ${key}: оно может разрешить доступ к разделу vacancies`)
  }
}
if (Object.keys(live.rules).some(key => key.startsWith('$'))) {
  throw new Error('Проверьте корневые правила с подстановочным ключом перед объединением правил')
}
live.rules.vacancies = recruitment.rules.vacancies
writeFileSync(destination, JSON.stringify(live, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
