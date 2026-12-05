/**
 * 「刚发完的图片能不能立刻看到」回归测试：
 * - 发送后 ~80ms：缩略图必须已经能渲染（内存暂存 Blob）
 * - 落盘完成后：blob URL 应被替换成「从 OPFS 读出」的新 URL，旧 URL 被回收
 * - 全程不能出现「已损坏」占位 / 文件卡
 *
 * 用法：node tools/image-instant.mjs（先 node tools/serve-dist.mjs 8091 && node scripts/build.mjs）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const shots = path.join(root, 'tools', 'shots')
mkdirSync(shots, { recursive: true })
const appUrl = process.env.SHOTS_URL ?? 'http://127.0.0.1:8091/'
const debugPort = 9243
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const sse = (text) =>
  [
    ['message_start', { type: 'message_start', message: { id: 'mi', model: 'deepseek-flash', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
    .join('')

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
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-instant-'))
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
        if (request.url.includes('/files')) return void respond(JSON.stringify({ id: 'fi', type: 'file' }), 'application/json')
        if (request.url.includes('/user/balance')) return void respond(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }), 'application/json')
        if (request.url.includes('/messages')) return void respond(sse('收到图片。'), 'text/event-stream')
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
      writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.data, 'base64'))
    }
    await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set(inputs[0], 'mock-instant'); set(inputs[1], '123456'); set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim().includes('创建'))?.click()`)
    await sleep(2800)

    // 通过 drop 加入一张图（相册/拍照/粘贴最终都走同一个 addDraftFiles → 发送流程）
    await evaluate(
      `(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 96; canvas.height = 96
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#2b6cff'; ctx.fillRect(0, 0, 96, 96)
        ctx.fillStyle = '#fff'; ctx.font = 'bold 36px sans-serif'; ctx.fillText('图', 20, 62)
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const file = new File([png], 'instant.png', { type: 'image/png' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        return true
      })()`
    )
    // 人为放慢 OPFS 写入，制造「界面已渲染、落盘还没完成」的时间窗，验证 URL 会被替换
    const delayed = await evaluate(
      `(() => {
        const proto = globalThis.FileSystemWritableFileStream && FileSystemWritableFileStream.prototype
        if (!proto || !proto.write) return false
        const original = proto.write
        proto.write = function (...args) {
          return new Promise((resolve, reject) => {
            setTimeout(() => original.apply(this, args).then(resolve, reject), 400)
          })
        }
        return true
      })()`
    )
    console.log('opfs write delayed:', delayed)
    await sleep(900)
    await evaluate(
      `(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '立刻显示测试'); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`
    )
    await sleep(200)
    await evaluate(`document.querySelector('button[aria-label*="发送"]')?.click()`)

    const snap = () =>
      evaluate(
        `(() => {
          const imgs = Array.from(document.querySelectorAll('img')).filter((img) => (img.src || '').startsWith('blob:'))
          const failed = document.querySelectorAll('[class*="failedIcon"], [class*="photoError"]').length
          const fileCards = Array.from(document.querySelectorAll('[class*="fileCard"], [class*="card"]')).filter((el) => (el.textContent || '').includes('instant.png')).length
          return {
            count: imgs.length,
            ok: imgs.map((img) => ({ w: img.naturalWidth, complete: img.complete, src: img.src.slice(0, 64) })),
            failed,
            fileCards,
            text: document.body.innerText.slice(0, 160),
          }
        })()`
      )
    await sleep(80)
    const early = await snap()
    await shot('r11-image-immediate')
    await sleep(1200)
    const late = await snap()
    console.log('early(80ms):', JSON.stringify(early))
    console.log('late(1.2s):', JSON.stringify(late))
    const oldSrc = early.ok[0]?.src
    const newSrc = late.ok[0]?.src
    console.log('url replaced:', oldSrc !== newSrc, '| old:', oldSrc?.slice(0, 56), '| new:', newSrc?.slice(0, 56))
    const oldRevoked = await evaluate(
      `(async () => {
        const url = ${JSON.stringify(oldSrc ?? '')}
        if (!url) return null
        await new Promise((resolve) => setTimeout(resolve, 1800))
        try {
          const response = await fetch(url)
          return response.ok
        } catch {
          return false
        }
      })()`
    )
    console.log('old url still reachable after 1.8s:', oldRevoked)
    await shot('r11-image-late')

    // 粘贴路径：ClipboardEvent + DataTransfer → 发完立刻看到缩略图
    const pasted = await evaluate(
      `(() => {
        const textarea = document.querySelector('textarea')
        if (!textarea) return 'no-textarea'
        const canvas = document.createElement('canvas')
        canvas.width = 64; canvas.height = 64
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#e05252'; ctx.fillRect(0, 0, 64, 64)
        return new Promise((resolve) => {
          canvas.toBlob((blob) => {
            const file = new File([blob], 'pasted.png', { type: 'image/png' })
            const dataTransfer = new DataTransfer()
            dataTransfer.items.add(file)
            const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dataTransfer })
            textarea.dispatchEvent(event)
            resolve({ ok: true, files: document.querySelectorAll('img').length })
          }, 'image/png')
        })
      })()`
    )
    await sleep(900)
    await evaluate(`(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '粘贴图片测试'); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(200)
    await evaluate(`document.querySelector('button[aria-label*="发送"]')?.click()`)
    await sleep(120)
    const pasteSnap = await evaluate(
      `(() => {
        const imgs = Array.from(document.querySelectorAll('img')).filter((img) => (img.src || '').startsWith('blob:'))
        const failed = document.querySelectorAll('[class*="failedIcon"]').length
        return { count: imgs.length, ok: imgs.map((img) => img.naturalWidth), failed, text: document.body.innerText.slice(0, 200) }
      })()`
    )
    console.log('paste path:', JSON.stringify(pasted), '->', JSON.stringify(pasteSnap))
    await shot('r11-image-paste')

    // 点开大图预览
    const opened = await evaluate(`(() => {
      const buttons = Array.from(document.querySelectorAll('button')).filter((b) => (b.getAttribute('aria-label') || '').includes('.png'))
      const target = buttons[buttons.length - 1]
      if (!target) return false
      target.click()
      return true
    })()`)
    await sleep(600)
    const preview = await evaluate(
      `(() => { const imgs = Array.from(document.querySelectorAll('img')).filter((i) => (i.src || '').startsWith('blob:')); return { opened: ${opened}, imgs: imgs.map((i) => ({ w: i.naturalWidth, h: i.naturalHeight, ok: i.complete && i.naturalWidth > 0 })) } })()`
    )
    console.log('preview:', JSON.stringify(preview))
    await shot('r11-image-preview2')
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
