/**
 * 第八轮 UI 验收（静态 dist：http://127.0.0.1:8091/）。
 *
 * 产出截图：
 * - r8-home.png             极简主页（顶部 2 按钮 + 底部输入框）
 * - r8-attach-sheet.png     加号附件面板
 * - r8-sider.png            侧边栏（只有搜索框 + 底部齿轮）
 * - r8-settings.png         设置首页（顶栏 44、卡片紧贴）
 * - r8-settings-sub.png     外观子页
 * - r8-select-down.png      位置信息下拉（下方向下展开，截在动画中段）
 * - r8-ripple.png           设置行按住（长按高亮 + 行级水波纹）
 * - r8-image.png            聊天图片缩略图 + 大图预览
 *
 * 用法：node tools/ui-shots3.mjs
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
const debugPort = 9239
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const fakeSse = (text) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg-r8', model: 'deepseek-flash', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 2 } }],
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
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-r8-'))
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
        if (request.url.includes('/files')) return void respond(JSON.stringify({ id: 'file-r8', type: 'file' }), 'application/json')
        if (request.url.includes('/user/balance')) return void respond(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }), 'application/json')
        if (request.url.includes('/messages')) return void respond(fakeSse('我看到你发的图片了，缩略图也能正常打开。'), 'text/event-stream')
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
    await session.send('Emulation.setLocaleOverride', { locale: 'zh-CN' })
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
    const touch = (type, points) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], index) => ({ x, y, id: index })) })
    const clickByText = (text) =>
      evaluate(
        `(() => { const n = Array.from(document.querySelectorAll('button, [role="button"], a')).find((el) => (el.textContent || '').trim().includes(${JSON.stringify(text)})); if (!n) return false; n.click(); return true })()`
      )
    const clickByLabel = (text) =>
      evaluate(
        `(() => { const n = Array.from(document.querySelectorAll('[aria-label]')).find((el) => (el.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})); if (!n) return false; n.click(); return true })()`
      )
    const fireBack = () =>
      evaluate(`(() => { const e = new Event('remember2:back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })()`)
    const headerInfo = () =>
      evaluate(`(() => { const h = document.querySelector('header'); return h ? { text: (h.textContent || '').trim().slice(0, 20), top: Math.round(h.getBoundingClientRect().top), h: Math.round(h.getBoundingClientRect().height) } : null })()`)

    // PIN
    await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set(inputs[0], 'mock-r8'); set(inputs[1], '123456'); set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await clickByText('创建')
    await sleep(2800)

    // 1) 极简主页
    await shot('r8-home')
    const home = await evaluate(
      `(() => {
        const buttons = Array.from(document.querySelectorAll('button')).filter((b) => {
          const r = b.getBoundingClientRect()
          return r.top < 80 && r.width > 30 && r.width < 60
        })
        const card = document.querySelector('textarea')?.closest('div[class*="card"], div[class*="composer"], div[class*="input"]')
        const cardRect = card ? card.getBoundingClientRect() : null
        const bodyText = document.querySelector('[class*="body"], [class*="main"]')?.textContent || ''
        const pill = Array.from(document.querySelectorAll('button')).filter((b) => (b.textContent || '').includes('深度思考') || (b.textContent || '').includes('智能搜索'))
        const pillRects = pill.map((b) => ({ w: Math.round(b.getBoundingClientRect().width), scroll: b.scrollWidth, client: b.clientWidth, text: (b.textContent || '').trim() }))
        const row = pill.length ? pill[0].parentElement.getBoundingClientRect().width : 0
        const paperclip = Array.from(document.querySelectorAll('button')).filter((b) => (b.getAttribute('aria-label') || '').includes('上传') || (b.getAttribute('aria-label') || '').includes('文件')).length
        return { topButtons: buttons.length, cardBottom: cardRect ? Math.round(cardRect.bottom) : null, hasGreeting: (document.body.innerText || '').includes('今天想聊些什么'), pillRects, pillRowWidth: Math.round(row), pngButtons: paperclip, text: document.body.innerText.slice(0, 120) }
      })()`
    )
    console.log('home:', JSON.stringify(home))

    // 2) 加号附件面板
    const plusOpened = await clickByLabel('添加附件')
    await sleep(500)
    await shot('r8-attach-sheet')
    const sheet = await evaluate(
      `(() => {
        const plus = document.querySelector('button[aria-label*="附件面板"], button[aria-label="添加附件"]')
        const labels = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
        return { expanded: plus ? plus.getAttribute('aria-expanded') : null, rotate: plus ? getComputedStyle(plus).transform : null, camera: labels.includes('拍照'), gallery: labels.includes('相册'), file: labels.includes('文件') }
      })()`
    )
    console.log('sheet:', plusOpened, JSON.stringify(sheet))
    await clickByLabel('收起附件面板')
    await sleep(300)

    // 3) 手势：左滑一半 → 打开抽屉
    await touch('touchStart', [[340, 430]])
    for (const x of [310, 280, 250, 220, 200]) {
      await sleep(16)
      await touch('touchMove', [[x, 430]])
    }
    await sleep(100)
    const half = await evaluate(`document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')`)
    await shot('r8-home-swipe-half')
    for (const x of [160, 120, 80, 40, 10]) {
      await sleep(14)
      await touch('touchMove', [[x, 430]])
    }
    await touch('touchEnd', [])
    await sleep(500)
    await shot('r8-sider')
    const sider = await evaluate(
      `(() => {
        const buttons = Array.from(document.querySelectorAll('button'))
        const gear = buttons.find((b) => (b.getAttribute('aria-label') || '').includes('设置'))
        const chat = buttons.find((b) => (b.textContent || '').trim() === '聊天')
        const newChatTop = buttons.filter((b) => (b.getAttribute('aria-label') || '') === '开启新对话' && b.getBoundingClientRect().top < 150).length
        const rect = (el) => (el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), bottom: Math.round(el.getBoundingClientRect().bottom), right: Math.round(el.getBoundingClientRect().right) } : null)
        return { gear: rect(gear), chat: Boolean(chat), topNewChat: newChatTop, search: Boolean(document.querySelector('input[placeholder*="搜索"]')) }
      })()`
    )
    console.log('half:', half, 'sider:', JSON.stringify(sider))

    // 右滑关闭
    await touch('touchStart', [[100, 430]])
    for (const x of [140, 180, 220, 260, 300]) {
      await sleep(14)
      await touch('touchMove', [[x, 430]])
    }
    await touch('touchEnd', [])
    await sleep(450)
    console.log('closed progress:', await evaluate(`document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')`))

    // 4) 发消息（含一张图）→ 图片渲染
    const dropped = await evaluate(
      `(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 80; canvas.height = 80
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#2b6cff'; ctx.fillRect(0, 0, 80, 80)
        ctx.fillStyle = '#fff'; ctx.font = 'bold 36px sans-serif'; ctx.fillText('图', 18, 56)
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        const file = new File([png], 'test.png', { type: 'image/png' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        return true
      })()`
    )
    await sleep(1200)
    await evaluate(
      `(() => { const t = document.querySelector('textarea'); if (!t) return false; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '看看这张图'); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`
    )
    await sleep(200)
    await clickByLabel('发送')
    await sleep(2200)
    const image = await evaluate(
      `(() => {
        const thumb = Array.from(document.querySelectorAll('img')).find((img) => (img.src || '').startsWith('blob:'))
        if (!thumb) return { found: false, text: document.body.innerText.slice(0, 120) }
        return { found: true, ok: thumb.complete && thumb.naturalWidth > 0, w: thumb.naturalWidth }
      })()`
    )
    console.log('image:', JSON.stringify(image))
    await shot('r8-chat-image')
    if (image.found) {
      await clickByLabel('test.png')
      await sleep(700)
      const preview = await evaluate(
        `(() => { const imgs = Array.from(document.querySelectorAll('img')).filter((i) => (i.src || '').startsWith('blob:')); return imgs.map((i) => ({ ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth })) })()`
      )
      console.log('preview:', JSON.stringify(preview))
      await shot('r8-image-preview')
      await clickByText('关闭')
      await sleep(300)
    }

    // 5) 打开设置：密度
    // new chat with a different role
    const before = await evaluate(`document.body.innerText.includes('看看这张图')`)
    await clickByLabel('开启新对话')
    await sleep(600)
    await clickByText('新建角色')
    await sleep(700)
    const editorOpened = await evaluate(`document.body.innerText.includes('新建角色')`)
    await evaluate(`(() => {
      const inputs = Array.from(document.querySelectorAll('input'))
      const name = inputs.find((el) => (el.placeholder || '').includes('小满') || (el.placeholder || '').includes('名字') || (el.placeholder || '').includes('角色'))
      const target = name || inputs[0]
      if (!target) return false
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(target, '角色B')
      target.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await sleep(200)
    await clickByText('保存')
    await sleep(900)
    const afterSave = await evaluate(`document.body.innerText.includes('选择角色')`)
    await clickByText('角色B')
    await sleep(200)
    await clickByText('开始')
    await sleep(800)
    const welcome = await evaluate(`({ hasTextarea: Boolean(document.querySelector('textarea')), hasOld: document.body.innerText.includes('看看这张图') })`)
    await evaluate(`(() => { const t = document.querySelector('textarea'); if (!t) return false; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '角色B新会话'); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(200)
    await clickByLabel('发送')
    await sleep(2500)
    const chats = await evaluate(`(async () => {
      const root = await navigator.storage.getDirectory()
      const chatsDir = await root.getDirectoryHandle('chats')
      const out = []
      for await (const [name, handle] of chatsDir.entries()) {
        if (handle.kind !== 'directory') continue
        let chat = ''
        let messages = ''
        try { chat = await (await (await handle.getFileHandle('chat.json')).getFile()).text() } catch {}
        try { messages = await (await (await handle.getFileHandle('messages.json')).getFile()).text() } catch {}
        out.push({ name, roleId: (() => { try { return JSON.parse(chat).roleId } catch { return null } })(), hasOld: messages.includes('看看这张图'), hasNew: messages.includes('角色B新会话') })
      }
      return out
    })()`)
    console.log('before:', before, 'editor:', editorOpened, 'rolePage after save:', afterSave, 'welcome:', JSON.stringify(welcome))
    console.log('chats:', JSON.stringify(chats))
    await shot('r8-new-chat-role')
    await clickByLabel('设置')
    await sleep(700)
    await shot('r8-settings')
    const density = await evaluate(
      `(() => {
        const h = document.querySelector('header')
        const rows = Array.from(document.querySelectorAll('[class*="groupRow"]'))
        const hRect = h ? h.getBoundingClientRect() : null
        return { header: hRect ? { top: Math.round(hRect.top), h: Math.round(hRect.height) } : null, firstRowTop: rows[0] ? Math.round(rows[0].getBoundingClientRect().top) : null }
      })()`
    )
    console.log('density:', JSON.stringify(density))

    // 6) 进入外观；位置信息下拉：向下展开（截动画中段）
    await clickByText('外观')
    await sleep(650)
    await shot('r8-settings-sub')
    const selectTrigger = await evaluate(
      `(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('请选择省份'))
        if (!btn) return null
        btn.scrollIntoView({ block: 'center' })
        return true
      })()`
    )
    await sleep(300)
    const triggerRect = await evaluate(
      `(() => { const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('请选择省份')); if (!btn) return null; const r = btn.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`
    )
    if (triggerRect) {
      await touch('touchStart', [[triggerRect.x, triggerRect.y]])
      await touch('touchEnd', [])
      await sleep(80)
      await shot('r8-select-down')
      const menu = await evaluate(
        `(() => {
          const trigger = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('请选择省份'))
          const menus = Array.from(document.querySelectorAll('[role="listbox"], [class*="menu"], [class*="dropdown"]')).filter((el) => el.getBoundingClientRect().height > 20)
          const menuEl = menus.find((el) => el !== trigger)
          if (!menuEl || !trigger) return null
          const mr = menuEl.getBoundingClientRect(); const tr = trigger.getBoundingClientRect()
          const style = getComputedStyle(menuEl)
          return { menuTop: Math.round(mr.top), triggerBottom: Math.round(tr.bottom), direction: mr.top >= tr.bottom - 2 ? 'down' : 'up', transformOrigin: style.transformOrigin, animation: style.animationName }
        })()`
      )
      console.log('select menu:', JSON.stringify(menu))
      await sleep(500)
      await shot('r8-select-open')
      await session.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(300)
    }

    // 7) 设置页实例保留：外观滚动位置在返回再进入后保持
    const scrollInfo = await evaluate(
      `(() => { const sc = Array.from(document.querySelectorAll('*')).find((el) => el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY !== 'visible'); if (!sc) return null; sc.scrollTop = 120; return { before: Math.round(sc.scrollTop) } })()`
    )
    await sleep(200)
    const scrolled = await evaluate(`(() => { const sc = Array.from(document.querySelectorAll('*')).find((el) => el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY !== 'visible'); return sc ? Math.round(sc.scrollTop) : null })()`)
    await fireBack()
    await sleep(500)
    await clickByText('外观')
    await sleep(650)
    const restored = await evaluate(`(() => { const sc = Array.from(document.querySelectorAll('*')).find((el) => el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY !== 'visible'); return sc ? Math.round(sc.scrollTop) : null })()`)
    console.log('pane scroll:', JSON.stringify(scrollInfo), 'scrolled:', scrolled, 'restored:', restored)

    // 8) 返回键：外观 → 设置首页 → 聊天（转场中段各截一张，确认不是空白重载）
    const back1 = await fireBack()
    await sleep(90)
    await shot('r8-transition-mid-sub')
    await sleep(400)
    const after1 = await headerInfo()
    const back2 = await fireBack()
    await sleep(90)
    await shot('r8-transition-mid-page')
    await sleep(700)
    const after2 = await evaluate(`({ header: (() => { const h = document.querySelector('header'); return h ? (h.textContent || '').trim().slice(0, 16) : null })(), hasTextarea: Boolean(document.querySelector('textarea')) })`)
    console.log('back:', back1, JSON.stringify(after1), '|', back2, JSON.stringify(after2))
    await shot('r8-after-back')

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
