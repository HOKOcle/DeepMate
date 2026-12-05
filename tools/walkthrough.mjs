/**
 * 界面走查：起本地静态服务 + 无头 Edge/Chrome，自动完成 PIN 设置，然后逐页截图。
 * 产物：tools/shots/*.png，控制台打印每步结果与收集到的报错。
 *
 * 用法：node tools/walkthrough.mjs
 */
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const dist = path.join(root, 'dist')
const shots = path.join(root, 'tools', 'shots')
const debugPort = 9225
mkdirSync(shots, { recursive: true })

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.content': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  let filePath = path.join(dist, decodeURIComponent(url.pathname))
  if (!filePath.startsWith(dist) || statSync(filePath, { throwIfNoEntry: false })?.isDirectory()) {
    filePath = path.join(dist, 'index.html')
  }
  if (!existsSync(filePath)) {
    response.writeHead(404)
    response.end('not found')
    return
  }
  response.writeHead(200, {
    'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
  })
  createReadStream(filePath).pipe(response)
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const connect = (wsUrl, onEvent) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    const events = []
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === undefined) {
        events.push(message)
        onEvent?.(message)
        return
      }
      const entry = pending.get(message.id)
      if (!entry) {
        return
      }
      pending.delete(message.id)
      if (message.error) {
        entry.reject(new Error(message.error.message))
      } else {
        entry.resolve(message.result)
      }
    })
    socket.addEventListener('error', reject)
    socket.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          id += 1
          const current = id
          return new Promise((res, rej) => {
            pending.set(current, { resolve: res, reject: rej })
            socket.send(JSON.stringify({ id: current, method, params }))
          })
        },
        events,
        close: () => socket.close(),
      })
    })
  })

/** 用假 SSE 满足一次聊天请求，界面走查不需要真实模型输出 */
const fakeSse = (text) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg-walk', model: 'deepseek-flash', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  return events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
}

const toBase64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const CLICK_BY_TEXT = `
;(function clickByText(text) {
  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [data-ripple]'))
  const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
  if (!target) return false
  target.click()
  return true
})`

const CLICK_BY_LABEL = `
;(function clickByLabel(text) {
  const nodes = Array.from(document.querySelectorAll('[aria-label]'))
  const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(text))
  if (!target) return false
  target.click()
  return true
})`

const SEND_MESSAGE = `
;(function sendMessage(text) {
  const input = document.querySelector('textarea')
  if (!input) return 'no-input'
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const buttons = Array.from(document.querySelectorAll('button'))
  const send = buttons.find((node) => (node.getAttribute('aria-label') || '').includes('发送'))
  if (send) { send.click(); return 'sent' }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  return 'enter'
})`

const main = async () => {
  const browserPath = BROWSERS.find((candidate) => existsSync(candidate))
  if (!browserPath) {
    throw new Error('未找到 Edge/Chrome')
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-walk-'))
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1000,900',
      '--force-device-scale-factor=1',
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: 'ignore' }
  )
  const errors = []
  try {
    let target = null
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await sleep(400)
      try {
        const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
        target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
        if (target) {
          break
        }
      } catch {
        // 未就绪
      }
    }
    if (!target) {
      throw new Error('无法连接浏览器')
    }
    const sessionRef = { current: null }
    const session = await connect(target.webSocketDebuggerUrl, (event) => {
      if (event.method !== 'Fetch.requestPaused') {
        return
      }
      const { requestId, request } = event.params
      const active = sessionRef.current
      if (!active) {
        return
      }
      const cors = [
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'access-control-allow-headers', value: '*' },
        { name: 'access-control-allow-methods', value: 'POST, GET, OPTIONS' },
      ]
      if (request.method === 'OPTIONS') {
        void active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 204,
          responseHeaders: cors,
        })
        return
      }
      const json = (body, code = 200) =>
        active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: code,
          responseHeaders: [...cors, { name: 'content-type', value: 'application/json' }],
          body: toBase64(JSON.stringify(body)),
        })
      if (request.url.includes('/models')) {
        void json({ data: [{ id: 'deepseek-flash' }] })
        return
      }
      if (request.url.includes('/anthropic/v1/messages')) {
        void active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [...cors, { name: 'content-type', value: 'text/event-stream' }],
          body: toBase64(fakeSse('嗯，我在。今天先别做饭了，楼下那家你上次说想再吃一次。')),
        })
        return
      }
      if (request.url.includes('/user/balance')) {
        void json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] })
        return
      }
      void active.send('Fetch.continueRequest', { requestId })
    })
    sessionRef.current = session
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: 'https://api.deepseek.com/*' }],
    })
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Page.enable')
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1000,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    })
    await session.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
    await sleep(3500)

    const evaluate = async (expression) => {
      const result = await session.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (result.exceptionDetails) {
        errors.push(String(result.exceptionDetails.text))
      }
      return result.result?.value
    }
    const shot = async (name) => {
      const png = await session.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.data, 'base64'))
      return name
    }

    // 1) PIN 设置：填入 API Key 与两次 PIN，点「创建」
    const filled = await evaluate(`
      (() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        const set = (el, value) => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set(inputs[0], 'mock-smoke-test-key')
        set(inputs[1], '123456')
        set(inputs[2], '123456')
        return 'ok'
      })()
    `)
    await sleep(300)
    await evaluate(`${CLICK_BY_TEXT}('创建')`)
    await sleep(2500)
    await shot('01-welcome')
    const title = await evaluate('document.querySelector("title")?.textContent')
    console.log('PIN fill:', filled, '| title:', title)

    // 2) 抽屉：记忆
    const memoryClicked = await evaluate(`${CLICK_BY_TEXT}('记忆')`)
    await sleep(1200)
    await shot('02-memory')
    console.log('memory click:', memoryClicked, '| text:', (await evaluate('document.body.innerText.slice(0, 300)'))?.replace(/\n/g, ' / '))

    // 3) 返回 + 设置
    await evaluate(`${CLICK_BY_TEXT}('返回')`)
    await sleep(600)
    const settingsClicked = await evaluate(`${CLICK_BY_TEXT}('设置')`)
    await sleep(1200)
    await shot('03-settings')
    console.log('settings click:', settingsClicked)

    // 4) 设置 → 外观
    await evaluate(`${CLICK_BY_TEXT}('外观')`)
    await sleep(900)
    await shot('04-appearance')

    // 5) 回聊天页：先解锁（刷新后需要 PIN），再发一条消息（走假 SSE），看气泡与按钮栏
    await session.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
    await sleep(2500)
    const unlocked = await evaluate(`
      (() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length === 0) return 'no-lock'
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(inputs[0], '123456')
        inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
        return 'filled'
      })()
    `)
    await sleep(400)
    await evaluate(`${CLICK_BY_TEXT}('解锁')`)
    await sleep(2000)
    const sendResult = await evaluate(`${SEND_MESSAGE}('今天有点累，晚上不想做饭了。')`)
    await sleep(3500)
    await shot('05-chat')
    console.log('unlock:', unlocked, '| send:', sendResult)

    // 6) 新建对话（必须选角色）
    const newChatClicked = await evaluate(`${CLICK_BY_LABEL}('新对话')`)
    await sleep(1200)
    await shot('06-roles')
    console.log('new chat click:', newChatClicked)

    await sleep(300)
    const pageErrors = session.events
      .filter((event) => event.method === 'Runtime.exceptionThrown')
      .map((event) => String(event.params.exceptionDetails.text))
    const consoleErrors = session.events
      .filter((event) => event.method === 'Log.entryAdded' && event.params.entry.level === 'error')
      .map((event) => String(event.params.entry.text))
    console.log('=== ERRORS ===')
    console.log([...errors, ...pageErrors, ...consoleErrors].join('\n') || '(none)')
    session.close()
  } finally {
    browser.kill()
    server.close()
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 临时目录被占用
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
