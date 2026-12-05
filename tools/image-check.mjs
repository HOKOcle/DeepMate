/**
 * 图片附件渲染诊断（第七轮反馈：聊天里图片显示「已损坏」）。
 * 用页面内 canvas 生成一张 PNG，通过 drop 事件加入草稿 → 发送 → 检查缩略图/大图/大图 blob 类型。
 *
 * 用法：node tools/image-check.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const appUrl = process.env.SHOTS_URL ?? 'http://localhost:8090/'
const debugPort = 9235
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const fakeSse = (text) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg-img', model: 'deepseek-flash', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  return events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
}

const connect = (wsUrl, onEvent) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === undefined) {
        onEvent?.(message)
        return
      }
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message))
      else entry.resolve(message.result)
    })
    socket.addEventListener('error', reject)
    socket.addEventListener('open', () =>
      resolve({
        send(method, params = {}) {
          id += 1
          const current = id
          return new Promise((res, rej) => {
            pending.set(current, { resolve: res, reject: rej })
            socket.send(JSON.stringify({ id: current, method, params }))
          })
        },
        close: () => socket.close(),
      })
    )
  })

const main = async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-img-'))
  const browser = spawn(
    browserPath,
    ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, '--no-first-run', '--disable-gpu', '--window-size=390,900', appUrl],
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
        if (target) break
      } catch {}
    }
    if (!target) throw new Error('无法连接浏览器')
    let sessionRef = null
    const session = await connect(target.webSocketDebuggerUrl, (event) => {
      if (event.method === 'Fetch.requestPaused') {
        const active = sessionRef
        if (!active) return
        const { requestId, request } = event.params
        const cors = [
          { name: 'access-control-allow-origin', value: '*' },
          { name: 'access-control-allow-headers', value: '*' },
          { name: 'access-control-allow-methods', value: 'POST, GET, OPTIONS' },
        ]
        const respond = (body, contentType, code = 200) =>
          active.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: code,
            responseHeaders: [...cors, { name: 'content-type', value: contentType }],
            body: b64(body),
          })
        if (request.method === 'OPTIONS') {
          void active.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors })
          return
        }
        if (request.url.includes('/models')) return void respond(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }), 'application/json')
        if (request.url.includes('/files')) return void respond(JSON.stringify({ id: 'file-img-1', type: 'file', filename: 'test.png' }), 'application/json')
        if (request.url.includes('/user/balance')) return void respond(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }), 'application/json')
        if (request.url.includes('/messages')) return void respond(fakeSse('我看到你发的图片了。'), 'text/event-stream')
        void active.send('Fetch.continueRequest', { requestId })
        return
      }
      if (event.method === 'Runtime.exceptionThrown') errors.push(`EXCEPTION ${event.params.exceptionDetails.text}`)
      if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') errors.push(`LOG ${event.params.entry.text}`)
    })
    sessionRef = session
    await session.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/*' }] })
    await session.send('Page.enable')
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await session.send('Page.navigate', { url: appUrl })
    await sleep(3500)

    const evaluate = async (expression) => {
      const result = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) return `[eval-error] ${result.exceptionDetails.text}`
      return result.result?.value
    }
    const shot = async (name) => {
      const png = await session.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(root, 'tools', 'shots', `${name}.png`), Buffer.from(png.data, 'base64'))
    }
    // PIN
    await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
          el.dispatchEvent(new Event('input', { bubbles: true }))
        }
        set(inputs[0], 'mock-img-test'); set(inputs[1], '123456'); set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await evaluate(
      `Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim().includes('创建'))?.click()`
    )
    await sleep(2800)

    // 页面内生成 PNG 并通过 drop 加入草稿
    const dropped = await evaluate(
      `(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 96; canvas.height = 96
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#2b6cff'; ctx.fillRect(0, 0, 96, 96)
        ctx.fillStyle = '#fff'; ctx.font = 'bold 40px sans-serif'; ctx.fillText('图', 18, 64)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const file = new File([blob], 'test.png', { type: 'image/png' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })
        document.dispatchEvent(event)
        return { size: blob.size, name: file.name, type: file.type }
      })()`
    )
    await sleep(1500)
    const draft = await evaluate(
      `(() => {
        const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({ src: img.src.slice(0, 40), ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth }))
        return { imgs, text: document.body.innerText.slice(0, 160) }
      })()`
    )
    console.log('dropped:', JSON.stringify(dropped))
    console.log('draft imgs:', JSON.stringify(draft))
    await shot('img-draft')

    // 输入文字并发送
    await evaluate(
      `(() => {
        const textarea = document.querySelector('textarea')
        if (!textarea) return false
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, '看看这张图')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`
    )
    await sleep(200)
    await evaluate(`document.querySelector('button[aria-label*="发送"]')?.click()`)
    await sleep(2500)
    const sent = await evaluate(
      `(() => {
        const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({ src: img.src.slice(0, 48), ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth, alt: img.alt }))
        return { imgs, text: document.body.innerText.slice(0, 240) }
      })()`
    )
    console.log('sent imgs:', JSON.stringify(sent))
    await shot('img-sent')

    // 重新加载页面 → 解锁 → 打开会话，检查本地原件能否再次渲染（关掉页面再打开的真实场景）
    await session.send('Page.reload')
    await sleep(3500)
    const afterReload = await evaluate(
      `(() => ({ inputs: document.querySelectorAll('input').length, text: document.body.innerText.slice(0, 200), buttons: Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 12) }))()`
    )
    console.log('after reload:', JSON.stringify(afterReload))
    const pinInputs = afterReload?.inputs ?? 0
    if (pinInputs > 0) {
      await evaluate(
        `(() => {
          const input = document.querySelector('input')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '123456')
          input.dispatchEvent(new Event('input', { bubbles: true }))
          return 'filled'
        })()`
      )
      await sleep(200)
      await evaluate(
        `(() => { const b = Array.from(document.querySelectorAll('button')).find((el) => /解锁|进入|打开/.test((el.textContent || '').trim())); if (b) { b.click(); return true } return false })()`
      )
      await sleep(2500)
    }
    // 选择第一个会话
    const opened = await evaluate(
      `(() => {
        const row = Array.from(document.querySelectorAll('[data-ripple]')).find((el) => (el.textContent || '').includes('新对话'))
        if (!row) return false
        row.click()
        return true
      })()`
    )
    await sleep(1500)
    const reloaded = await evaluate(
      `(() => {
        const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({ src: (img.src || '').slice(0, 48), ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth, alt: img.alt }))
        return { opened: ${JSON.stringify(opened)}, imgs, text: document.body.innerText.slice(0, 200) }
      })()`
    )
    console.log('reloaded:', JSON.stringify(reloaded))
    await shot('img-reloaded')

    // 检查消息图片的 blob URL 内容类型与头字节
    const blobInfo = await evaluate(
      `(async () => {
        const img = Array.from(document.querySelectorAll('img')).find((el) => (el.src || '').startsWith('blob:'))
        if (!img) return { found: false }
        const response = await fetch(img.src)
        const buffer = await response.arrayBuffer()
        const bytes = Array.from(new Uint8Array(buffer).slice(0, 12))
        return { found: true, url: img.src, type: response.headers.get('content-type'), size: buffer.byteLength, head: bytes, natural: img.naturalWidth }
      })()`
    )
    console.log('blob info:', JSON.stringify(blobInfo))
    if (blobInfo?.found) {
      await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'test.png' || (b.getAttribute('aria-label') || '').includes('test.png'))?.click()`)
      await sleep(700)
      const modal = await evaluate(
        `(() => {
          const imgs = Array.from(document.querySelectorAll('img')).filter((img) => img.naturalWidth >= 0 && (img.src || '').startsWith('blob:')).map((img) => ({ ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight }))
          return { imgs, text: document.body.innerText.slice(-200) }
        })()`
      )
      console.log('preview:', JSON.stringify(modal))
      await shot('img-preview')
    }
    console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)')
    session.close()
  } finally {
    browser.kill()
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {}
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
