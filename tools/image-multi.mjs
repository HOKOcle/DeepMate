/**
 * 图片附件渲染诊断（多命名场景）：
 * - 正常 test.png / IMG.JPG / 无扩展名 image/jpeg / 后缀与内容不符
 * 用来判断「已损坏」是编码问题还是 MIME/扩展名判断问题。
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
const appUrl = process.env.SHOTS_URL ?? 'http://127.0.0.1:8091/'
const debugPort = 9237
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const connect = (wsUrl, onEvent) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === undefined) return onEvent?.(message)
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result)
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
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-img2-'))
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
        const respond = (body, contentType) =>
          active.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [...cors, { name: 'content-type', value: contentType }], body: b64(body) })
        if (request.method === 'OPTIONS') {
          void active.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors })
          return
        }
        if (request.url.includes('/models')) return void respond(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }), 'application/json')
        if (request.url.includes('/files')) return void respond(JSON.stringify({ id: 'file-x', type: 'file' }), 'application/json')
        if (request.url.includes('/messages'))
          return void respond(
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm', model: 'deepseek-flash', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } })}\n\nevent: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '收到图。' } })}\n\nevent: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\nevent: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 2 } })}\n\nevent: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
            'text/event-stream'
          )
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
    await session.send('Page.navigate', { url: appUrl })
    await sleep(3500)
    const evaluate = async (expression) => {
      const result = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) return `[eval-error] ${result.exceptionDetails.text}`
      return result.result?.value
    }
    await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set(inputs[0], 'mock-img2'); set(inputs[1], '123456'); set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim().includes('创建'))?.click()`)
    await sleep(2800)

    const dropped = await evaluate(
      `(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 80; canvas.height = 80
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#36f'; ctx.fillRect(0, 0, 80, 80)
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
        const make = (blob, name, type) => new File([blob], name, { type })
        const files = [
          make(png, 'normal.png', 'image/png'),
          make(jpeg, 'UPPER.JPG', 'image/jpeg'),
          make(jpeg, 'noext', 'image/jpeg'),
          make(png, 'mismatch.jpg', 'image/jpeg'),
        ]
        const dataTransfer = new DataTransfer()
        for (const file of files) dataTransfer.items.add(file)
        document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        return files.map((f) => ({ name: f.name, type: f.type, size: f.size }))
      })()`
    )
    await sleep(1500)
    const draft = await evaluate(
      `(() => {
        const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({ src: (img.src || '').slice(0, 24), ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth }))
        const failed = document.querySelectorAll('[class*="failedIcon"], [class*="overlay"]').length
        return { imgs, failed, text: document.body.innerText.slice(0, 200) }
      })()`
    )
    console.log('dropped:', JSON.stringify(dropped))
    console.log('draft:', JSON.stringify(draft))
    const png = await session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(shots, 'img-multi-draft.png'), Buffer.from(png.data, 'base64'))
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
