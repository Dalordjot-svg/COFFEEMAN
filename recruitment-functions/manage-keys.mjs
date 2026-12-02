import { randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'

const [file, action, id, role] = process.argv.slice(2)
if (!file || !['issue', 'remove'].includes(action) || !/^[a-z0-9_-]{1,32}$/.test(id ?? '') ||
    (action === 'issue' && (!['manager', 'recruiter'].includes(role) || !process.stdout.isTTY))) {
  process.stderr.write('Использование (приватный терминал): node manage-keys.mjs <file> issue <id> <manager|recruiter>\n')
  process.stderr.write('Отзыв кода: node manage-keys.mjs <file> remove <id>\n')
  process.exit(1)
}

let users = []
try {
  users = JSON.parse(readFileSync(file, 'utf8')).users
} catch (error) {
  if (error.code !== 'ENOENT' || action === 'remove') throw error
}

const version = randomUUID()
let pin
if (action === 'remove' && !users.some(user => user.id === id)) throw new Error('Сотрудник не найден')
if (action === 'issue') {
  if (users.length >= 12 && !users.some(user => user.id === id)) throw new Error('Допускается до 12 сотрудников')
  do {
    pin = String(randomInt(1_000_000)).padStart(6, '0')
  } while (users.some(user => timingSafeEqual(
    scryptSync(pin, Buffer.from(user.salt, 'hex'), 64), Buffer.from(user.hash, 'hex'),
  )))
}
users = users.filter(user => user.id !== id)
if (pin !== undefined) {
  const salt = randomBytes(32)
  users.push({ id, role, salt: salt.toString('hex'), hash: scryptSync(pin, salt, 64).toString('hex') })
}

const temporary = `${file}.${randomUUID()}`
writeFileSync(temporary, JSON.stringify({ version, users }), { mode: 0o600, flag: 'wx' })
renameSync(temporary, file)
if (pin !== undefined) process.stdout.write(`Новый PIN для ${id}: ${pin}\n`)
process.stdout.write(`Версия ключей для Realtime Database: ${version}\n`)
