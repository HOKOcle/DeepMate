/**
 * 第九轮验收（静态 dist http://127.0.0.1:8091/）：
 * 1) 空白页 / 聊天页输入卡矩形完全一致
 * 2) 聊天页顶栏高度、设置页上移（header 40 / 首卡 top=40）
 * 3) 有内容的聊天页左滑拉出抽屉、抽屉右滑关闭（touch）
 * 4) 消息操作栏：无分享、7 个按钮、移动端两排
 * 5) 「忘掉这一轮」标签可点 → 确认 → 恢复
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
const debugPort = 9241
const browserPath = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((candidate) => existsSync(candidate))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const fakeSse = (text) =>
  [
    ['message_start', { type: 'message_start', message: { id: 'm9', model: 'deepseek-flash', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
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
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-r9-'))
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
        if (request.url.includes('/files')) return void respond(JSON.stringify({ id: 'f9', type: 'file' }), 'application/json')
        if (request.url.includes('/user/balance')) return void respond(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }), 'application/json')
        if (request.url.includes('/messages')) return void respond(fakeSse('收到，这条回复用来测试操作栏和忘掉恢复。'), 'text/event-stream')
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
    const clickByLabel = (text) =>
      evaluate(`(() => { const n = Array.from(document.querySelectorAll('[aria-label]')).find((el) => (el.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})); if (!n) return false; n.click(); return true })()`)
    const clickByText = (text) =>
      evaluate(`(() => { const n = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim().includes(${JSON.stringify(text)})); if (!n) return false; n.click(); return true })()`)
    const cardRect = () =>
      evaluate(
        `(() => {
          const textarea = document.querySelector('textarea')
          if (!textarea) return null
          let node = textarea.parentElement
          let found = null
          while (node && node !== document.body) {
            const style = getComputedStyle(node)
            const r = node.getBoundingClientRect()
            if (parseFloat(style.borderRadius) >= 20 && r.width > 200) { found = r; break }
            node = node.parentElement
          }
          if (!found) found = textarea.getBoundingClientRect()
          return { x: Math.round(found.left), w: Math.round(found.width), bottom: Math.round(found.bottom) }
        })()`
      )

    // PIN
    await evaluate(
      `(() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }
        set(inputs[0], 'mock-r9'); set(inputs[1], '123456'); set(inputs[2], '123456')
        return 'ok'
      })()`
    )
    await sleep(300)
    await clickByText('创建')
    await sleep(2800)

    const blankCard = await cardRect()
    const blankHeader = await evaluate(`(() => { const b = document.querySelector('button[aria-label*="侧边栏"], button[aria-label*="边栏"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), h: 44 } })()`)
    await shot('r9-home-blank')

    // 发消息
    await evaluate(`(() => { const t = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '测试宽度一致性'); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(200)
    await clickByLabel('发送')
    await sleep(2200)
    const chatCard = await cardRect()
    const chatHeader = await evaluate(`(() => { const b = document.querySelector('button[aria-label*="侧边栏"], button[aria-label*="边栏"]'); if (!b) return null; const r = b.getBoundingClientRect(); const h = b.parentElement ? b.parentElement.getBoundingClientRect().height : null; return { x: Math.round(r.left), y: Math.round(r.top), headerH: h ? Math.round(h) : null } })()`)
    console.log('blankCard:', JSON.stringify(blankCard), 'chatCard:', JSON.stringify(chatCard), 'equal:', JSON.stringify(blankCard) === JSON.stringify(chatCard))
    console.log('blankHeader:', JSON.stringify(blankHeader), 'chatHeader:', JSON.stringify(chatHeader))
    await shot('r9-chat')

    // 有内容的聊天页左滑 → 抽屉
    await touch('touchStart', [[330, 600]])
    for (const x of [300, 270, 240, 210, 190]) {
      await sleep(16)
      await touch('touchMove', [[x, 600]])
    }
    await sleep(80)
    const chatSwipeProgress = await evaluate(`document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')`)
    await shot('r9-chat-swipe-half')
    for (const x of [150, 110, 70, 30, 5]) {
      await sleep(14)
      await touch('touchMove', [[x, 600]])
    }
    await touch('touchEnd', [])
    await sleep(500)
    const drawerAfterChatSwipe = await evaluate(`({ progress: document.querySelector('#root > div').style.getPropertyValue('--drawer-progress'), label: (document.querySelector('input[placeholder*="搜索"]') ? 'has-search' : 'no-search') })`)
    console.log('chat swipe:', chatSwipeProgress, JSON.stringify(drawerAfterChatSwipe))
    await shot('r9-drawer-from-chat')

    // 抽屉右滑关闭
    await touch('touchStart', [[80, 500]])
    for (const x of [110, 150, 190, 230, 270]) {
      await sleep(14)
      await touch('touchMove', [[x, 500]])
    }
    await touch('touchEnd', [])
    await sleep(450)
    console.log('close progress:', await evaluate(`document.querySelector('#root > div').style.getPropertyValue('--drawer-progress')`))

    // 操作栏：无分享、7 个按钮、两排
    const actions = await evaluate(
      `(() => {
        const rows = Array.from(document.querySelectorAll('[class*="actions"]')).filter((el) => el.querySelectorAll('button').length >= 5)
        const bar = rows.sort((a, b) => b.querySelectorAll('button').length - a.querySelectorAll('button').length)[0]
        if (!bar) return null
        const labels = Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || '')
        const tops = Array.from(bar.querySelectorAll('button')).map((b) => Math.round(b.getBoundingClientRect().top))
        const buttons = Array.from(bar.querySelectorAll('button'))
        const rightmost = buttons[buttons.length - 1]
        const barRect = bar.getBoundingClientRect()
        return {
          count: labels.length,
          hasShare: labels.some((l) => /分享|share/i.test(l)),
          rows: new Set(tops).size,
          labels,
          barRight: Math.round(barRect.right),
          lastRight: Math.round(rightmost.getBoundingClientRect().right),
          rightGap: Math.round(barRect.right - rightmost.getBoundingClientRect().right),
        }
      })()`
    )
    console.log('actions:', JSON.stringify(actions))
    await shot('r9-actions')

    // 忘掉 → 标签 → 恢复
    const forgot = await clickByLabel('忘掉')
    await sleep(700)
    const tagInfo = await evaluate(
      `(() => { const b = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').includes('已忘掉')); if (!b) return null; return { text: (b.textContent || '').trim() } })()`
    )
    console.log('forgot:', forgot, JSON.stringify(tagInfo))
    await shot('r9-forgotten')
    if (tagInfo) {
      await evaluate(`(() => { const b = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').includes('已忘掉')); b.click(); return true })()`)
      await sleep(400)
      const dialog = await evaluate(`(() => { const t = document.querySelector('[class*="modal"]'); return { open: Boolean(t), text: document.body.innerText.slice(-160) } })()`)
      console.log('restore dialog:', JSON.stringify(dialog))
      await shot('r9-restore-confirm')
      const confirmed = await evaluate(
        `(() => {
          const buttons = Array.from(document.querySelectorAll('button')).filter((el) => (el.textContent || '').trim() === '恢复')
          const target = buttons[buttons.length - 1]
          if (!target) return false
          target.click()
          return true
        })()`
      )
      await sleep(900)
      const afterRestore = await evaluate(
        `(() => ({ confirmed: ${JSON.stringify(confirmed)}, tag: Boolean(Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim().includes('已忘掉'))), toast: document.body.innerText.slice(-160) }))()`
      )
      console.log('after restore:', JSON.stringify(afterRestore))
      await shot('r9-restored')
    }

    // 设置密度（先等恢复 toast 消失，避免遮住第一张卡片）
    await sleep(2200)
    await clickByLabel('设置')
    await sleep(700)
    const density = await evaluate(
      `(() => { const h = document.querySelector('header'); const row = document.querySelector('[class*="groupRow"]'); return { headerH: h ? Math.round(h.getBoundingClientRect().height) : null, headerTop: h ? Math.round(h.getBoundingClientRect().top) : null, firstRowTop: row ? Math.round(row.getBoundingClientRect().top) : null } })()`
    )
    console.log('density:', JSON.stringify(density))
    // 模拟状态栏 40 / 手势条 24：检查设置页重复避让是否只剩 20px、页面底色与 frame 一致
    await evaluate(`(() => { const root = document.documentElement; root.style.setProperty('--safe-top', '40px'); root.style.setProperty('--safe-bottom', '24px'); return true })()`)
    await sleep(250)
    const safeInfo = await evaluate(
      `(() => {
        const frame = document.querySelector('#root > div')
        const header = document.querySelector('header')
        const row = document.querySelector('[class*="groupRow"]')
        const page = Array.from(document.querySelectorAll('[class*="page"]')).find((el) => getComputedStyle(el).position === 'fixed')
        const bg = (el) => (el ? getComputedStyle(el).backgroundColor : null)
        return {
          framePadTop: frame ? getComputedStyle(frame).paddingTop : null,
          headerH: header ? Math.round(header.getBoundingClientRect().height) : null,
          headerTop: header ? Math.round(header.getBoundingClientRect().top) : null,
          firstRowTop: row ? Math.round(row.getBoundingClientRect().top) : null,
          frameBg: bg(frame),
          pageBg: bg(page),
        }
      })()`
    )
    console.log('safe-area settings:', JSON.stringify(safeInfo))
    await shot('r10-settings-safe')
    await evaluate(`(() => { const root = document.documentElement; root.style.removeProperty('--safe-top'); root.style.removeProperty('--safe-bottom'); return true })()`)
    await sleep(200)
    await shot('r9-settings')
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
