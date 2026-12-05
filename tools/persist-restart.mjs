/**
 * 持久化验证：完整的「关掉 App → 重新打开」。
 *
 * 第一段：无头浏览器（独立 user-data-dir）设置 PIN、发一句话、等记忆卡写入；
 * 然后杀掉浏览器进程（等价关掉 App）。
 * 第二段：用同一个 user-data-dir 重新拉起浏览器（等价重新打开 App），输入 PIN 解锁，
 * 检查会话是否恢复、记忆页是否有卡片。OPFS 数据在同一个 profile 下必须还在。
 *
 * 用法：node tools/persist-restart.mjs   （需要 dev server 在 localhost:8090）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const shots = path.join(root, 'tools', 'shots')
mkdirSync(shots, { recursive: true })
const appUrl = process.env.REPRO_URL ?? 'http://localhost:8090/'
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
if (!browserPath) {
  throw new Error('未找到 Edge/Chrome')
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
const sse = (events) =>
  events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
const chatSse = (text) =>
  sse([
    ['message_start', { type: 'message_start', message: { id: 'msg-persist', model: 'deepseek-flash', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } }],
    ['message_stop', { type: 'message_stop' }],
  ])
const jsonSse = (value) => chatSse(JSON.stringify(value))

const EXTRACT = {
  cards: [
    {
      type: '偏好',
      text: '他喜欢喝可乐、吃薯片',
      tags: ['可乐', '薯片'],
      evidence: '我喜欢喝可乐',
      ctx: '',
      conflictWith: null,
    },
  ],
}

let debugPort = 9228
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

const launch = async (userDataDir) => {
  debugPort += 1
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
      appUrl,
    ],
    { stdio: 'ignore' }
  )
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
    try {
      browser.kill()
    } catch {
      // ignore
    }
    throw new Error('无法连接浏览器')
  }
  const sessionRef = { current: null }
  const session = await connect(target.webSocketDebuggerUrl, (event) => {
    if (event.method !== 'Fetch.requestPaused') {
      return
    }
    const active = sessionRef.current
    if (!active) {
      return
    }
    const { requestId, request } = event.params
    const cors = [
      { name: 'access-control-allow-origin', value: '*' },
      { name: 'access-control-allow-headers', value: '*' },
      { name: 'access-control-allow-methods', value: 'POST, GET, OPTIONS' },
    ]
    if (request.method === 'OPTIONS') {
      void active.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors })
      return
    }
    const jsonSse = (payload) =>
      active.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [...cors, { name: 'content-type', value: 'text/event-stream' }],
        body: b64(JSON.stringify(payload)),
      })
    if (request.url.includes('/models')) {
      void active.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [...cors, { name: 'content-type', value: 'application/json' }],
        body: b64(JSON.stringify({ data: [{ id: 'deepseek-flash' }] })),
      })
      return
    }
    if (request.url.includes('/anthropic/v1/messages')) {
      let body = {}
      try {
        body = JSON.parse(request.postData ?? '{}')
      } catch {
        body = {}
      }
      const system = typeof body.system === 'string' ? body.system : ''
      let text = '嗯，我记住了。'
      if (system.includes('记忆整理助手')) {
        text = JSON.stringify(EXTRACT)
      } else if (system.includes('记忆检索助手')) {
        text = JSON.stringify({ types: ['偏好'] })
      }
      void active.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [...cors, { name: 'content-type', value: 'text/event-stream' }],
        body: b64(chatSse(text)),
      })
      return
    }
    void active.send('Fetch.continueRequest', { requestId })
  })
  sessionRef.current = session
  await session.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/*' }] })
  await session.send('Runtime.enable')
  await session.send('Page.enable')
  return { browser, session }
}

const evaluate = async (session, expression) => {
  const result = await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (result.exceptionDetails) {
    return `[eval-error] ${result.exceptionDetails.text}`
  }
  return result.result?.value
}

const clickByText = (session, text) =>
  evaluate(
    session,
    `(function clickByText(value) {
      const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple], a'))
      const target = nodes.find((node) => (node.textContent || '').trim().includes(value))
      if (target) { target.click(); return true }
      return false
    })(${JSON.stringify(text)})`
  )

const clickByLabel = (session, text) =>
  evaluate(
    session,
    `(function clickByLabel(value) {
      const nodes = Array.from(document.querySelectorAll('[aria-label]'))
      const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(value))
      if (target) { target.click(); return true }
      return false
    })(${JSON.stringify(text)})`
  )

const fillPinAndUnlock = async (session) => {
  const filled = await evaluate(
    session,
    `(() => {
      const inputs = Array.from(document.querySelectorAll('input'))
      if (inputs.length === 0) return 'no-lock'
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inputs[0], '123456')
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
      return 'filled'
    })()`
  )
  await sleep(300)
  await clickByText(session, '解锁')
  return filled
}

const main = async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-persist-'))
  let first = null
  let cardTextBefore = ''
  try {
    // ---------- 第一段：设置 PIN、发消息、等记忆写入 ----------
    first = await launch(userDataDir)
    await sleep(3000)
    const pinFilled = await evaluate(
      first.session,
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
          el.dispatchEvent(new Event('input', { bubbles: true }))
        }
        set(inputs[0], 'mock-persist-mock')
        set(inputs[1], '123456')
        set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await clickByText(first.session, '创建')
    await sleep(2500)
    await evaluate(
      first.session,
      `(function sendMessage(text) {
        const input = document.querySelector('textarea')
        if (!input) return 'no-input'
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return 'typed'
      })('我喜欢喝可乐，也喜欢吃薯片')`
    )
    await sleep(200)
    await clickByLabel(first.session, '发送')
    await sleep(8000)
    await clickByText(first.session, '记忆')
    await sleep(1500)
    cardTextBefore = await evaluate(first.session, 'document.body.innerText.slice(0, 400)')
    const opfsBefore = await evaluate(
      first.session,
      `(async () => {
        const root = await navigator.storage.getDirectory()
        const entries = []
        const walk = async (dir, prefix) => {
          for await (const [name, handle] of dir.entries()) {
            if (handle.kind === 'directory') { await walk(await dir.getDirectoryHandle(name), prefix + name + '/') }
            else { entries.push(prefix + name) }
          }
        }
        await walk(root, '')
        const persisted = await navigator.storage.persisted()
        return { entries: entries.sort(), persisted }
      })()`
    )
    console.log('PIN:', pinFilled)
    console.log('=== 第一段（写入后）记忆页 ===')
    console.log(cardTextBefore)
    console.log('=== 第一段 OPFS 文件 ===')
    console.log(JSON.stringify(opfsBefore, null, 1))

    // ---------- 关掉浏览器（等价关掉 App） ----------
    await first.session.send('Browser.close').catch(() => undefined)
    first.browser.kill()
    await sleep(2000)
    first = null

    // ---------- 第二段：同一 profile 重新打开 ----------
    const second = await launch(userDataDir)
    await sleep(3500)
    const unlocked = await fillPinAndUnlock(second.session)
    await sleep(2500)
    await clickByText(second.session, '记忆')
    await sleep(1500)
    const cardTextAfter = await evaluate(second.session, 'document.body.innerText.slice(0, 600)')
    const shot = await second.session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(shots, 'persist-restart.png'), Buffer.from(shot.data, 'base64'))
    console.log('=== 第二段（重新打开后）unlock:', unlocked, '===')
    console.log(cardTextAfter)

    const hasCard = cardTextAfter.includes('他喜欢喝可乐')
    const hasSession = cardTextAfter.includes('新对话') || cardTextAfter.includes('我喜欢喝可乐')
    console.log('=== 结论 ===')
    console.log(JSON.stringify({ hasCard, hasSession, cardTextBefore: cardTextBefore.includes('他喜欢喝可乐') }))
    await second.session.send('Browser.close').catch(() => undefined)
    second.browser.kill()
  } finally {
    if (first) {
      try {
        first.browser.kill()
      } catch {
        // ignore
      }
    }
    await sleep(500)
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 浏览器仍占用临时目录
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
