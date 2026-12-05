/**
 * 第七轮（UI 细节修正）验收截图与交互检查。
 *
 * 产出：
 * - r7-home.png              主页（鲸鱼+问候、顶部贴近、输入卡贴底、胶囊图标+文字）
 * - r7-attach-sheet.png      加号附件面板（输入框被顶起、加号变叉）
 * - r7-home-swipe-half.png   主页左滑一半（抽屉跟手）
 * - r7-sider.png             侧边栏全开（搜索栏、收紧行距、底部等高按钮、会话头像）
 * - r7-settings.png          设置首页（标题栏下紧接第一组卡片）
 * - r7-settings-ripple.png   设置行按住（长按高亮 + 行级水波纹）
 * - r7-settings-sub.png      外观子页（位置信息双下拉等宽）
 *
 * 用法：node tools/ui-shots2.mjs（dev server: localhost:8090）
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
const debugPort = 9233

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

const fakeSse = (text) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg-r7', model: 'deepseek-flash', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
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
        close: () => socket.close(),
      })
    })
  })

const main = async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-shots2-'))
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
      if (event.method === 'Fetch.requestPaused') {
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
        if (request.url.includes('/models')) {
          void respond(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }), 'application/json')
          return
        }
        if (request.url.includes('/user/balance')) {
          void respond(
            JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }),
            'application/json'
          )
          return
        }
        if (request.url.includes('/messages')) {
          void respond(fakeSse('嗯，我在。今天先别做饭了，楼下那家你上次说想再吃一次。'), 'text/event-stream')
          return
        }
        void active.send('Fetch.continueRequest', { requestId })
        return
      }
      if (event.method === 'Runtime.exceptionThrown') {
        errors.push(`EXCEPTION ${event.params.exceptionDetails.text}`)
      }
      if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') {
        errors.push(`LOG ${event.params.entry.text}`)
      }
    })
    sessionRef = session
    await session.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/*' }] })
    await session.send('Page.enable')
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await session.send('Emulation.setLocaleOverride', { locale: 'zh-CN' })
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
    const clickByLabel = (text) =>
      evaluate(
        `(() => {
          const nodes = Array.from(document.querySelectorAll('[aria-label]'))
          const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(${JSON.stringify(text)}))
          if (!target) return false
          target.click()
          return true
        })()`
      )
    const clickByText = (text) =>
      evaluate(
        `(() => {
          const nodes = Array.from(document.querySelectorAll('button, [role="button"], a'))
          const target = nodes.find((node) => (node.textContent || '').trim().includes(${JSON.stringify(text)}))
          if (!target) return false
          target.click()
          return true
        })()`
      )
    const currentHeader = () =>
      evaluate(
        `(() => {
          const h = document.querySelector('header')
          return h ? { text: (h.textContent || '').trim().slice(0, 24), top: Math.round(h.getBoundingClientRect().top) } : null
        })()`
      )
    const fireBack = () =>
      evaluate(
        `(() => { const e = new Event('remember2:back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })()`
      )

    // 1) 首次设置 PIN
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
    await clickByText('创建')
    await sleep(2800)
    console.log('PIN:', pinFilled)
    await shot('r7-home')

    // 2) 加号附件面板
    const plusOpened = await clickByLabel('添加附件')
    await sleep(500)
    await shot('r7-attach-sheet')
    const sheetState = await evaluate(
      `(() => {
        const plus = document.querySelector('button[aria-label*="附件面板"], button[aria-label="添加附件"]')
        const labels = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
        return {
          plusExpanded: plus ? plus.getAttribute('aria-expanded') : null,
          hasCamera: labels.includes('拍照'),
          hasGallery: labels.includes('相册'),
          hasFile: labels.includes('文件'),
          rotate: plus ? getComputedStyle(plus).transform : null,
        }
      })()`
    )
    console.log('attach sheet:', plusOpened, JSON.stringify(sheetState))
    await clickByLabel('收起附件面板')
    await sleep(350)

    // 3) 左滑一半 → 拖到底打开抽屉
    await touch('touchStart', [[340, 430]])
    for (const x of [310, 280, 250, 220, 200]) {
      await sleep(16)
      await touch('touchMove', [[x, 430]])
    }
    await sleep(100)
    const half = await evaluate(
      "document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')"
    )
    console.log('half swipe progress:', half)
    await shot('r7-home-swipe-half')
    for (const x of [160, 120, 80, 40, 10]) {
      await sleep(14)
      await touch('touchMove', [[x, 430]])
    }
    await touch('touchEnd', [])
    await sleep(500)
    await shot('r7-sider')
    const siderState = await evaluate(
      `(() => {
        const buttons = Array.from(document.querySelectorAll('button'))
        const gear = buttons.find((b) => (b.getAttribute('aria-label') || '').includes('设置'))
        const chat = buttons.find((b) => (b.textContent || '').trim() === '聊天')
        const rect = (el) => (el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), bottom: Math.round(el.getBoundingClientRect().bottom) } : null)
        return { gear: rect(gear), chat: rect(chat) }
      })()`
    )
    console.log('sider bottom buttons:', JSON.stringify(siderState))

    // 右滑关闭抽屉
    await touch('touchStart', [[100, 430]])
    for (const x of [140, 180, 220, 260, 300]) {
      await sleep(14)
      await touch('touchMove', [[x, 430]])
    }
    await touch('touchEnd', [])
    await sleep(450)
    console.log(
      'after right-swipe close progress:',
      await evaluate("document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')")
    )

    // 4) 发一条消息产生会话（mock SSE）
    const sent = await evaluate(
      `(() => {
        const textarea = document.querySelector('textarea')
        if (!textarea) return 'no-textarea'
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, '今天有点累，晚上不想做饭了。')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
        return 'typed'
      })()`
    )
    await sleep(250)
    const sendClicked = await clickByLabel('发送')
    await sleep(1800)
    console.log('send:', sent, sendClicked, 'header:', JSON.stringify(await currentHeader()))
    const domDebug = await evaluate(
      `(() => {
        const labels = Array.from(document.querySelectorAll('[aria-label]')).map((n) => n.getAttribute('aria-label'))
        const rows = Array.from(document.querySelectorAll('button')).filter((b) => (b.textContent || '').includes('新对话'))
        return { labels: labels.slice(0, 24), rows: rows.length, textareas: document.querySelectorAll('textarea').length, body: document.body.innerText.slice(0, 120) }
      })()`
    )
    console.log('dom debug:', JSON.stringify(domDebug))

    // 5) 再开抽屉：会话头像居中 + 三点菜单右缘对齐
    const openedByButton = (await clickByLabel('侧边栏')) || (await clickByLabel('边栏'))
    console.log('drawer opened by button:', openedByButton)
    await sleep(550)
    const avatarCheck = await evaluate(
      `(() => {
        const rows = Array.from(document.querySelectorAll('[data-ripple]')).filter((el) => (el.textContent || '').includes('新对话'))
        const row = rows[0]
        if (!row) return null
        const avatar = row.querySelector('[class*="avatar"]')
        if (!avatar) return { rowRight: Math.round(row.getBoundingClientRect().right) }
        const ar = avatar.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(avatar)
        const tr = range.getBoundingClientRect()
        return {
          avatar: { w: Math.round(ar.width), h: Math.round(ar.height) },
          dx: Math.round((tr.left + tr.right) / 2 - (ar.left + ar.right) / 2),
          dy: Math.round((tr.top + tr.bottom) / 2 - (ar.top + ar.bottom) / 2),
          text: (avatar.textContent || '').trim(),
          rowRight: Math.round(row.getBoundingClientRect().right),
        }
      })()`
    )
    console.log('avatar check:', JSON.stringify(avatarCheck))
    // 长按会话行打开菜单（不松手 600ms）
    const rowCenter = await evaluate(
      `(() => {
        const rows = Array.from(document.querySelectorAll('[data-ripple]')).filter((el) => (el.textContent || '').includes('新对话'))
        const row = rows[0]
        if (!row) return null
        const r = row.getBoundingClientRect()
        return { x: r.left + r.width * 0.6, y: r.top + r.height / 2 }
      })()`
    )
    if (rowCenter) {
      await touch('touchStart', [[rowCenter.x, rowCenter.y]])
      await sleep(600)
      const menuCheck = await evaluate(
        `(() => {
          const menu = document.querySelector('[role="menu"]')
          const rows = Array.from(document.querySelectorAll('[data-ripple]')).filter((el) => (el.textContent || '').includes('新对话'))
          const row = rows[0]
          if (!menu || !row) return null
          const mr = menu.getBoundingClientRect()
          const rr = row.getBoundingClientRect()
          return { menuRight: Math.round(mr.right), rowRight: Math.round(rr.right), diff: Math.round(mr.right - rr.right), items: menu.querySelectorAll('[role="menuitem"]').length }
        })()`
      )
      console.log('menu anchor check:', JSON.stringify(menuCheck))
      await shot('r7-sider-menu')
      await touch('touchEnd', [])
      await sleep(200)
      await session.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(300)
    }
    await clickByLabel('设置')
    await sleep(700)
    await shot('r7-settings')
    const density = await evaluate(
      `(() => {
        const h = document.querySelector('header')
        const row = document.querySelector('[class*="groupRow"]')
        const rr = row ? row.getBoundingClientRect() : null
        return {
          header: h ? { top: Math.round(h.getBoundingClientRect().top), h: Math.round(h.getBoundingClientRect().height) } : null,
          firstRow: rr ? { top: Math.round(rr.top), h: Math.round(rr.height) } : null,
        }
      })()`
    )
    console.log('settings density:', JSON.stringify(density))

    // 6) 按住第一行：长按高亮 + 行级水波纹（松手后进入子页则退回）
    const rowRect = await evaluate(
      `(() => {
        const row = document.querySelector('[class*="groupRowButton"], button[class*="groupRow"]')
        if (!row) return null
        const r = row.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`
    )
    console.log('row rect:', JSON.stringify(rowRect))
    if (rowRect) {
      await touch('touchStart', [[rowRect.x, rowRect.y]])
      await sleep(300)
      const pressState = await evaluate(
        `({ press: document.querySelectorAll('.ds-press[data-active="true"]').length, wave: document.querySelectorAll('.ds-ripple').length })`
      )
      console.log('press state:', JSON.stringify(pressState))
      await shot('r7-settings-ripple')
      await touch('touchEnd', [])
      await sleep(500)
      const headerAfterPress = await currentHeader()
      if (!headerAfterPress || headerAfterPress.text !== '设置') {
        await fireBack()
        await sleep(500)
      }
    }

    // 7) 外观子页：位置信息双下拉等宽
    const subOpened = await clickByText('外观')
    await sleep(650)
    await shot('r7-settings-sub')
    const subInfo = await evaluate(
      `(() => {
        const picks = Array.from(document.querySelectorAll('button')).filter((b) => {
          const text = (b.textContent || '').trim()
          return text.includes('省份') || text.includes('市')
        })
        return {
          header: (() => { const h = document.querySelector('header'); return h ? (h.textContent || '').trim().slice(0, 16) : null })(),
          widths: picks.slice(0, 2).map((b) => Math.round(b.getBoundingClientRect().width)),
        }
      })()`
    )
    console.log('settings sub:', subOpened, JSON.stringify(subInfo))

    // 8) 系统返回键逐级：外观 → 设置首页 → 聊天
    const back1 = await fireBack()
    await sleep(450)
    const afterBack1 = await currentHeader()
    const back2 = await fireBack()
    await sleep(700)
    const afterBack2 = await evaluate(
      `({ header: (() => { const h = document.querySelector('header'); return h ? (h.textContent || '').trim().slice(0, 20) : null })(), hasTextarea: Boolean(document.querySelector('textarea')) })`
    )
    console.log('back1:', back1, 'header:', JSON.stringify(afterBack1), '| back2:', back2, 'after:', JSON.stringify(afterBack2))
    await shot('r7-after-back')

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
