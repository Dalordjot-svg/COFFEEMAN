import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'

const project = 'demo-coffeeman-recruitment'
const browserHost = process.env.RECRUITMENT_TEST_URL
const rtdb = 'http://127.0.0.1:9000'
const functions = `http://127.0.0.1:5001/${project}/us-central1`
const identity = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1'
const firebaseCode = await readFile(new URL('../../vacancies/firebase.js', import.meta.url), 'utf8')
const pin = process.env.RECRUITMENT_TEST_PIN
const recruiterPin = process.env.RECRUITMENT_TEST_RECRUITER_PIN
const version = process.env.RECRUITMENT_TEST_VERSION
if (!pin || !recruiterPin || !version) throw new Error('Provide generated test keys for the emulators')

async function database(path, { method = 'GET', data, token, params = '' } = {}) {
  const authQuery = token && token !== 'owner' ? `&auth=${encodeURIComponent(token)}` : ''
  return fetch(`${rtdb}/vacancies/${path}.json?ns=${project}-default-rtdb${params}${authQuery}`, {
    method, headers: { ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token === 'owner' ? { Authorization: 'Bearer owner' } : {}) },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  })
}

async function callable(name, data, token) {
  const result = await fetch(`${functions}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ data }),
  })
  return result.json()
}

async function auth(method, data) {
  const response = await fetch(`${identity}/accounts:${method}?key=test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, returnSecureToken: true }),
  })
  assert.equal(response.status, 200)
  return (await response.json()).idToken
}

async function browserContext(browser, viewport, isMobile = false) {
  const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile, ignoreHTTPSErrors: true })
  await context.route('**/vacancies/firebase.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: firebaseCode
      .replace('getAuth, inMemoryPersistence', 'getAuth, connectAuthEmulator, inMemoryPersistence')
      .replace('getDatabase, ref', 'getDatabase, connectDatabaseEmulator, ref')
      .replace('getFunctions, httpsCallable', 'getFunctions, connectFunctionsEmulator, httpsCallable')
      .replace('const app = initializeApp', `Object.assign(firebaseConfig, { projectId: '${project}', apiKey: 'test', databaseURL: 'https://${project}-default-rtdb.firebaseio.com' })
const app = initializeApp`)
      .replace('const ready = setPersistence', `connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
connectDatabaseEmulator(db, '127.0.0.1', 9000)
connectFunctionsEmulator(functions, '127.0.0.1', 5001)
const ready = setPersistence`),
  }))
  return context
}

async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true)
  const dialog = page.locator('dialog[open]')
  if (await dialog.count()) assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true)
}

test('recruitment across Firebase emulators and browser', { timeout: 165_000 }, async () => {
  assert.equal((await database('settings/keyVersion', { method: 'PUT', data: version, token: 'owner' })).status, 200)
  const browser = await chromium.launch({
    executablePath: process.env.RECRUITMENT_CHROMIUM || undefined,
    proxy: process.env.RECRUITMENT_TEST_HTTPS_PROXY ?
      { server: process.env.RECRUITMENT_TEST_HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  try {
    const desktop = await browserContext(browser, { width: 1440, height: 1000 })
    const phone = await browserContext(browser, { width: 390, height: 844 }, true)
    const hr = await desktop.newPage()
    const candidate = await phone.newPage()
    hr.setDefaultTimeout(8000)
    candidate.setDefaultTimeout(8000)
    const consoleErrors = []
    const pageErrors = []
    for (const page of [hr, candidate]) {
      page.on('pageerror', error => pageErrors.push(error.message))
      page.on('console', event => {
        const { url } = event.location()
        if (event.type() === 'error' && !url.startsWith(functions)) consoleErrors.push(event.text())
      })
    }

    await hr.goto(`${browserHost}/vacancies/hr.html`)
    await candidate.goto(`${browserHost}/vacancies/`)
    await noOverflow(hr)
    await noOverflow(candidate)
    await hr.getByRole('button', { name: '1', exact: true }).click()
    await expect(hr.getByRole('img', { name: 'Введено 1 из 6 цифр' })).toBeVisible()
    await hr.getByRole('button', { name: 'Удалить последнюю цифру' }).click()
    await expect(hr.getByRole('img', { name: 'Введено 0 из 6 цифр' })).toBeVisible()
    const wrong = String((Number(pin) + 1) % 1_000_000).padStart(6, '0')
    await hr.keyboard.type(wrong)
    await expect(hr.locator('#login-panel')).toHaveAttribute('data-phase', 'checking', { timeout: 3000 })
    await expect(hr.getByText('Неверный код доступа')).toBeVisible({ timeout: 25_000 })
    await expect(hr.locator('#login-panel')).toHaveAttribute('data-phase', 'ready')
    await expect(hr.getByRole('img', { name: 'Введено 0 из 6 цифр' })).toBeVisible()
    await hr.keyboard.type(pin)
    await expect(hr.getByText('Вход подтверждён')).toBeVisible({ timeout: 25_000 })
    await expect(hr.getByRole('heading', { name: 'Главная' })).toBeVisible()
    await expect(hr.getByText('Данные онлайн')).toBeVisible()

    await hr.getByRole('button', { name: 'Настройки' }).click()
    await hr.getByLabel('Оператор персональных данных').fill('Учебная кофейня')
    await hr.getByLabel('Контакт для вопросов').fill('hr@example.test')
    await hr.getByLabel('Текст условий').fill('Учебные условия обработки вымышленных данных.')
    await hr.getByRole('button', { name: 'Опубликовать условия' }).click()
    await expect(hr.locator('#policy-result')).toHaveText('Сохранено')

    await hr.getByRole('button', { name: 'Вакансии', exact: true }).click()
    await hr.getByRole('button', { name: 'Создать вакансию' }).click()
    const jobEditor = hr.locator('#job-form')
    for (const [field, data] of Object.entries({
      title: 'Бариста · тест', salary: '60 000 ₽', schedule: '2/2', address: 'Тестовая улица, 10',
      requirements: 'Желание учиться', duties: 'Готовить кофе',
    })) await jobEditor.locator(`[name="${field}"]`).fill(data)
    await jobEditor.getByRole('button', { name: 'Сохранить вакансию' }).click()
    const listing = hr.locator('#hr-job-list')
    await expect(listing.getByText('Бариста · тест')).toBeVisible()
    await expect(candidate.getByText('Сейчас открытых вакансий нет')).toBeVisible()
    await listing.getByRole('button', { name: 'Опубликовать' }).click()
    await expect(candidate.getByText('Бариста · тест')).toBeVisible()
    await candidate.getByText('Подробнее о вакансии').click()
    await expect(candidate.getByText('Готовить кофе', { exact: true })).toBeVisible()
    await candidate.getByRole('button', { name: 'Откликнуться' }).click()
    await noOverflow(candidate)
    await candidate.getByRole('button', { name: 'Далее' }).click()
    await expect(candidate.getByText('Шаг 1 из 3')).toBeVisible()
    for (const [field, data] of Object.entries({ name: 'Тестовый Кандидат', age: '16', city: 'Тестоград', phone: '+7 000 000-00-12' })) {
      await candidate.locator(`[name="${field}"]`).fill(data)
    }
    await candidate.getByRole('button', { name: 'Далее' }).click()
    await candidate.getByRole('button', { name: 'Назад' }).click()
    await expect(candidate.getByLabel('ФИО')).toHaveValue('Тестовый Кандидат')
    await candidate.getByRole('button', { name: 'Далее' }).click()
    for (const [field, data] of Object.entries({ school: 'Тестовый лицей', schedule: 'Вечера', experience: 'Без опыта', about: 'Люблю кофе' })) {
      await candidate.locator(`[name="${field}"]`).fill(data)
    }
    await candidate.getByRole('button', { name: 'Далее' }).click()
    await candidate.locator('[name="parentAware"]').selectOption('yes')
    await candidate.locator('[name="parentConsent"]').selectOption('ready')
    await candidate.getByText('Условия обработки персональных данных').click()
    await expect(candidate.getByText('Учебная кофейня')).toBeVisible()
    await candidate.locator('[name="consent"]').check()
    let release
    const barrier = new Promise(resolve => { release = resolve })
    let entered
    const received = new Promise(resolve => { entered = resolve })
    await candidate.route('**/recruitmentApply', async route => {
      if (route.request().method() === 'POST') {
        entered()
        await barrier
      }
      await route.continue()
    })
    await candidate.getByRole('button', { name: 'Отправить отклик' }).click()
    await Promise.race([received, new Promise((_, reject) => setTimeout(() => reject(new Error('Application did not reach Firebase')), 10_000))])
    await expect(candidate.getByText('Спасибо за отклик!')).toBeHidden()
    release()
    await expect(candidate.getByText('Спасибо за отклик!')).toBeVisible()
    await candidate.getByRole('button', { name: 'Готово' }).click()
    await expect(candidate.getByRole('button', { name: 'Отклик принят' })).toBeDisabled()

    await hr.getByRole('button', { name: 'Кандидаты' }).click()
    await hr.getByLabel('Поиск').fill('нет такого кандидата')
    await expect(hr.getByText('Анкеты по этому запросу не найдены')).toBeVisible()
    await hr.getByLabel('Поиск').fill('000-00-12')
    await hr.getByRole('button', { name: 'Открыть анкету: Тестовый Кандидат' }).click()
    await expect(hr.getByText('Тестовый лицей')).toBeVisible()
    await expect(hr.getByText('Родитель осведомлён')).toBeVisible()
    await hr.getByLabel('Новый комментарий').fill('<script>internal</script>')
    await hr.getByRole('button', { name: 'Добавить комментарий' }).click()
    await expect(hr.getByText('<script>internal</script>')).toBeVisible()
    const future = new Date(Date.now() + 86400_000).toISOString().slice(0, 10)
    await hr.getByLabel('Дата', { exact: true }).fill(future)
    await hr.getByLabel('Время', { exact: true }).fill('13:30')
    await hr.locator('#interview-form [name=format]').selectOption('online')
    await hr.getByLabel('Место, ссылка или телефон').fill('https://example.test/meeting')
    await hr.getByRole('button', { name: 'Назначить собеседование' }).click()
    await expect(hr.locator('#current-interview')).toContainText('13:30')
    await hr.getByRole('button', { name: 'Закрыть анкету' }).click()
    await hr.getByRole('button', { name: 'Собеседования' }).click()
    await expect(hr.getByText('https://example.test/meeting')).toBeVisible()
    await hr.getByRole('button', { name: 'Открыть анкету: Тестовый Кандидат' }).click()
    await hr.locator('#status-form select').selectOption('training')
    await hr.getByRole('button', { name: 'Сохранить статус' }).click()
    await expect(hr.locator('#profile').getByText('Допуск к обучению')).toBeVisible()
    await hr.getByRole('button', { name: 'Закрыть анкету' }).click()
    await hr.getByRole('button', { name: 'Обучение' }).click()
    await hr.getByRole('button', { name: 'Открыть анкету: Тестовый Кандидат' }).click()
    await hr.evaluate(() => {
      const printout = document.getElementById('printout')
      window.print = () => { window.printed = printout.cloneNode(true) }
    })
    await hr.getByRole('button', { name: 'Экспорт PDF · A4' }).click()
    await expect.poll(() => hr.evaluate(() => window.printed.textContent)).toContain('Тестовый Кандидат')
    await hr.evaluate(() => document.getElementById('printout').replaceChildren(...window.printed.childNodes))
    const pdf = await hr.pdf({ preferCSSPageSize: true })
    assert.match(pdf.toString('latin1'), /\/MediaBox \[0 0 59\d(?:\.\d+)? 84\d(?:\.\d+)?\]/)
    await hr.getByRole('button', { name: 'Архивировать' }).click()
    await expect(hr.getByRole('button', { name: 'Вернуть из архива' })).toBeVisible()
    await hr.getByRole('button', { name: 'Закрыть анкету' }).click()
    await hr.getByRole('button', { name: 'Архив' }).click()
    await expect(hr.locator('#archive-list').getByText('Тестовый Кандидат')).toBeVisible()

    await hr.getByRole('button', { name: 'Вакансии', exact: true }).click()
    await listing.getByRole('button', { name: 'Редактировать' }).click()
    await jobEditor.locator('[name="salary"]').fill('65 000 ₽')
    await jobEditor.getByRole('button', { name: 'Сохранить вакансию' }).click()
    await expect(candidate.getByText('65 000 ₽')).toBeVisible()

    // Confirm that the real rules deny direct access despite a valid anonymous ID token.
    const anon = await auth('signUp', {})
    const publishedQuery = '&orderBy=%22published%22&equalTo=true'
    assert.equal((await database('jobs')).status, 401)
    assert.equal((await database('jobs', { params: publishedQuery })).status, 200)
    assert.equal((await database('applications', { token: anon })).status, 401)
    assert.equal((await database('hrUsers', { token: anon })).status, 401)
    assert.equal((await database('settings/policyHistory', { token: anon })).status, 401)
    const stored = await (await database('applications', { token: 'owner' })).json()
    const [applicationId] = Object.keys(stored)
    assert.equal(Object.keys(stored).length, 1)
    assert.equal(stored[applicationId].status, 'training')
    assert.equal((await database(`applications/${applicationId}/status`, { method: 'PUT', data: 'rejected', token: anon })).status, 401)
    assert.equal((await database(`applications/${applicationId}`, { token: anon })).status, 401)
    const jobId = stored[applicationId].jobId
    const data = { name: 'Другой тест', age: 35, phone: '8 (000) 000-00-12', city: 'Тестоград', school: '',
      schedule: '2/2', experience: 'Без опыта', about: '', jobId, consentVersion: stored[applicationId].consentVersion }
    assert.equal((await callable('recruitmentApply', { ...data, consent: false }, anon)).error.status, 'INVALID_ARGUMENT')
    assert.equal((await callable('recruitmentApply', { ...data, consent: true }, anon)).result.accepted, true)
    assert.equal(Object.keys(await (await database('applications', { token: 'owner' })).json()).length, 1)

    const recruiter = await callable('recruitmentLogin', { pin: recruiterPin })
    assert.ok(recruiter.result?.token, JSON.stringify(recruiter.error))
    const recruiterToken = await auth('signInWithCustomToken', { token: recruiter.result.token })
    assert.equal((await database('applications', { token: recruiterToken })).status, 200)
    assert.equal((await database(`jobs/${jobId}/published`, { method: 'PUT', data: false, token: recruiterToken })).status, 401)
    assert.equal((await callable('recruitmentManage', { action: 'publish', target: jobId, payload: { published: false } }, recruiterToken)).error.status, 'PERMISSION_DENIED')
    assert.equal((await callable('recruitmentManage', { action: 'status', target: applicationId, payload: { status: 'rejected' } }, recruiterToken)).result.id, applicationId)
    const refreshed = await callable('recruitmentSession', { action: 'refresh' }, recruiterToken)
    assert.ok(refreshed.result, JSON.stringify(refreshed.error))
    assert.equal(refreshed.result.absolute, recruiter.result.absolute)
    assert.ok(refreshed.result.expires >= recruiter.result.expires)
    assert.equal((await callable('recruitmentSession', { action: 'logout' }, recruiterToken)).result !== undefined, true)
    assert.equal((await database('applications', { token: recruiterToken })).status, 401)

    await listing.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await expect(candidate.locator('#job-list').getByText('Бариста · тест')).toHaveCount(0)
    const closed = await database('jobs', { params: publishedQuery })
    assert.equal(closed.status, 200)
    assert.deepEqual(Object.keys((await closed.json()) ?? {}), [])
    assert.equal((await callable('recruitmentApply', { ...data, consent: true }, anon)).error.status, 'FAILED_PRECONDITION')

    const narrow = await phone.newPage()
    await narrow.goto(`${browserHost}/vacancies/hr.html`)
    await noOverflow(narrow)
    await narrow.clock.install()
    await narrow.keyboard.type(pin)
    await expect(narrow.getByRole('heading', { name: 'Главная' })).toBeVisible({ timeout: 25_000 })
    for (const name of ['Настройки', 'Кандидаты', 'Собеседования', 'Обучение', 'Вакансии', 'Архив', 'Главная']) {
      await narrow.getByRole('button', { name, exact: true }).click()
      await noOverflow(narrow)
    }
    await narrow.clock.fastForward(901_000)
    await expect(narrow.getByText('Сеанс заблокирован. Введите код доступа.')).toBeVisible()
    await expect(narrow.locator('#studio')).toBeHidden()
    await expect(narrow.locator('#archive-list')).toBeEmpty()

    await hr.getByRole('button', { name: 'Выйти' }).click()
    await expect(hr.getByText('Вы вышли из HR Studio.')).toBeVisible()
    await desktop.setOffline(true)
    await hr.keyboard.type(pin)
    await expect(hr.getByText('Нет подключения к интернету.')).toBeVisible()
    await desktop.setOffline(false)
    await expect(hr.locator('#login-panel')).toHaveAttribute('data-phase', 'ready')
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await callable('recruitmentLogin', { pin: wrong })).error.status, 'PERMISSION_DENIED')
    }
    const limit = await callable('recruitmentLogin', { pin })
    assert.equal(limit.error.status, 'RESOURCE_EXHAUSTED')
    assert.ok(limit.error.details.retryAfter > 0)

    assert.deepEqual(pageErrors, [])
    assert.deepEqual(consoleErrors, [])
  } finally {
    await browser.close()
  }
})
