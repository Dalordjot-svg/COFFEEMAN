import { randomInt, randomUUID, randomBytes, scryptSync } from 'node:crypto'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const root = new URL('../../', import.meta.url)
const key = new URL('recruitment-functions/.secret.local', root)
const version = randomUUID()
const first = randomInt(1_000_000)
const pins = [first, (first + 1234) % 1_000_000].map(n => String(n).padStart(6, '0'))
const users = ['manager', 'recruiter'].map((role, index) => {
  const salt = randomBytes(32)
  return { id: `test-${role}`, role, salt: salt.toString('hex'), hash: scryptSync(pins[index], salt, 64).toString('hex') }
})
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', jpg: 'image/jpeg' }
const server = createServer(async (request, response) => {
  let path = new URL(request.url, 'http://localhost').pathname
  if (path === '/vacancies/') path += 'index.html'
  const extension = path.split('.').at(-1)
  if (!/^\/(?:vacancies\/(?:assets\/)?[a-z.-]+|public\/mark\.svg)$/.test(path) || !Object.hasOwn(types, extension)) {
    response.writeHead(404).end()
    return
  }
  try {
    const body = await readFile(new URL(path.slice(1), root))
    response.writeHead(200, { 'Content-Type': types[extension] }).end(body)
  } catch {
    response.writeHead(404).end()
  }
})

await writeFile(key, `RECRUITMENT_HR_KEYS='${JSON.stringify({ version, users })}'\nRECRUITMENT_DEDUP_KEY=${randomBytes(32).toString('hex')}\n`,
  { flag: 'wx', mode: 0o600 })
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const env = { ...process.env, RECRUITMENT_TEST_PIN: pins[0], RECRUITMENT_TEST_RECRUITER_PIN: pins[1],
    RECRUITMENT_TEST_VERSION: version, RECRUITMENT_TEST_URL: `http://127.0.0.1:${server.address().port}` }
  env.RECRUITMENT_TEST_HTTPS_PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || ''
  // The Node Realtime Database SDK sends local WebSocket traffic through these proxies when set.
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[name]
  const child = spawn(process.env.RECRUITMENT_FIREBASE_CLI || 'firebase', [
    'emulators:exec', '--project', 'demo-coffeeman-recruitment', '--config', 'firebase.recruitment.emulator.json',
    '--only', 'auth,database,functions', 'node --test recruitment-functions/test/emulator.mjs',
  ], { cwd: fileURLToPath(root), env, stdio: 'inherit' })
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
} finally {
  server.close()
  await unlink(key)
}
