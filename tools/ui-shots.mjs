/**
 * 界面验收截图（本轮六项 UI 改动）：手机尺寸无头浏览器 + CDP 触摸手势。
 *
 * 产出：
 * - tools/shots/home-swipe-half.png   主页左滑到一半（手指未松开）
 * - tools/shots/sider-open.png        侧边栏全开
 * - tools/shots/settings-page.png     设置页
 * - tools/shots/settings-ripple.png   设置页某行按下时的水波纹（按住未松）
 *
 * 用法：node tools/ui-shots.mjs（需要 dev server 在 localhost:8090）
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
const appUrl = process.env.SHOTS_URL ?? 'http://localhost:8090/'
const debugPort = 9231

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

const main = async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-shots-'))
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=390,900',
      appUrl,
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

    let sessionRef = null
    const session = await connect(target.webSocketDebuggerUrl, (event) => {
      if (event.method === 'Runtime.exceptionThrown') {
        errors.push(`EXCEPTION ${event.params.exceptionDetails.text}`)
      }
      if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') {
        errors.push(`LOG ${event.params.entry.text}`)
      }
      if (event.method !== 'Fetch.requestPaused') {
        return
      }
      const active = sessionRef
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
      if (request.url.includes('/models')) {
        void active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [...cors, { name: 'content-type', value: 'application/json' }],
          body: b64(JSON.stringify({ data: [{ id: 'deepseek-flash' }] })),
        })
        return
      }
      void active.send('Fetch.continueRequest', { requestId })
    })
    sessionRef = session
    await session.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/*' }] })
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Page.enable')
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await session.send('Page.navigate', { url: appUrl })
    await sleep(3500)

    const evaluate = async (expression) => {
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
    const shot = async (name) => {
      const png = await session.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.data, 'base64'))
      return name
    }
    const touch = (type, points) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], index) => ({ x, y, id: index })),
      })

    // 1) 首次设置 PIN（mock /models 让 Key 校验通过）
    const pinFilled = await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
          el.dispatchEvent(new Event('input', { bubbles: true }))
        }
        set(inputs[0], 'mock-ui-shots')
        set(inputs[1], '123456')
        set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await evaluate(
      `(function clickByText(text) {
        const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple]'))
        const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
        if (target) { target.click(); return true }
        return false
      })('创建')`
    )
    await sleep(2800)
    console.log('PIN:', pinFilled)
    await shot('home-v2')

    // 调试：确认触摸是否产生 pointer 事件
    await evaluate(
      "window.__pe = []; const f = document.querySelector('#root > div'); f.addEventListener('pointerdown', (e) => window.__pe.push('down ' + e.pointerType + ' ' + e.clientX), true); f.addEventListener('pointermove', (e) => window.__pe.push('move ' + e.clientX), true);"
    )

    // 2) 主页左滑到一半：手指不松开时截图（主内容被挤开）
    await touch('touchStart', [[340, 430]])
    for (const x of [320, 300, 280, 250, 220, 200]) {
      await sleep(18)
      await touch('touchMove', [[x, 430]])
    }
    await sleep(120)
    await shot('home-swipe-half')
    const midText = await evaluate('document.body.innerText.slice(0, 200)')
    const debugState = await evaluate(
      "({ events: (window.__pe || []).slice(0, 14), progress: document.querySelector('#root > div').style.getPropertyValue('--drawer-progress') })"
    )
    console.log('DEBUG:', JSON.stringify(debugState))
    // 继续拖到全开再松手
    for (const x of [160, 120, 80, 40, 10]) {
      await sleep(16)
      await touch('touchMove', [[x, 430]])
    }
    await touch('touchEnd', [])
    await sleep(500)
    await shot('sider-open')
    console.log('mid:', JSON.stringify(midText))

    // 3) 打开设置页（齿轮 FAB 只有图标，按 aria-label 找）
    let opened = await evaluate(
      `(function clickByLabel(text) {
        const nodes = Array.from(document.querySelectorAll('[aria-label]'))
        const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(text))
        if (target) { target.click(); return true }
        return false
      })('设置')`
    )
    if (!opened) {
      opened = await evaluate(
        `(function clickByText(text) {
          const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple], a'))
          const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
          if (target) { target.click(); return true }
          return false
        })('设置')`
      )
    }
    await sleep(700)
    await shot('settings-page')
    console.log('settings opened:', opened)

    // 3.5) 进入二级页（外观），验证分组行与子页顶部栏
    const subOpened = await evaluate(
      `(function clickByText(text) {
        const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple], a'))
        const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
        if (target) { target.click(); return true }
        return false
      })('外观')`
    )
    await sleep(600)
    await shot('settings-sub-page')
    console.log('settings sub opened:', subOpened)
    // 返回设置首页，准备水波纹截图
    await evaluate(
      `(function clickByLabel(text) {
        const nodes = Array.from(document.querySelectorAll('[aria-label]'))
        const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(text))
        if (target) { target.click(); return true }
        return false
      })('返回')`
    )
    await sleep(600)

    // 4) 设置页按压水波纹：按住分组卡片里的第一行不放
    const rowRect = await evaluate(
      `(() => {
        const group = document.querySelector('[data-ripple-group]')
        const row = group ? group.querySelector('button, [role="button"], [role="switch"]') : null
        if (!row) return null
        const rect = row.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })()`
    )
    console.log('ripple row:', JSON.stringify(rowRect))
    const hit = await evaluate(
      "(() => { const node = document.elementFromPoint(195, 96); return { tag: node && node.tagName, cls: node && String(node.className).slice(0, 60) } })()"
    )
    const groups = await evaluate("document.querySelectorAll('[data-ripple-group]').length")
    console.log('hit:', JSON.stringify(hit), 'groups:', groups)
    if (rowRect) {
      await touch('touchStart', [[rowRect.x, rowRect.y]])
      await sleep(110)
      await shot('settings-ripple')
      await touch('touchEnd', [])
      await sleep(400)
    }
    const finalText = await evaluate('document.body.innerText.slice(0, 600)')
    console.log('=== FINAL TEXT ===')
    console.log(finalText)
    console.log('=== ERRORS ===')
    console.log(errors.length ? errors.join('\n') : '(none)')
    session.close()
  } finally {
    browser.kill()
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 浏览器占用临时目录
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
