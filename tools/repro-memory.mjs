/**
 * 记忆写入链路复现脚本（针对 dev server http://localhost:8090）。
 *
 * 本机没有可用的 DeepSeek Key，所以用 CDP Fetch 拦截 api.deepseek.com：
 * 聊天走流式、记忆提取/维度判断/摘要各返回符合协议的 JSON/SSE。
 * 目的是看 extractCards 到底在哪一步 return 0，以及卡片有没有落进 OPFS。
 *
 * 用法：node tools/repro-memory.mjs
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
/** ok | fenced | paraphrase | http400 | empty —— 用来复现真实模型可能出现的几种输出形态 */
const scenario = process.env.REPRO_SCENARIO ?? 'ok'
const debugPort = 9226

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const sse = (events) =>
  events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')

const chatSse = (text) =>
  sse([
    ['message_start', { type: 'message_start', message: { id: 'msg-chat', model: 'deepseek-flash', usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 15 } }],
    ['message_stop', { type: 'message_stop' }],
  ])

const jsonSse = (value) => chatSse(JSON.stringify(value))

/** 模拟模型的「正确 JSON」：偏好卡，evidence 逐字取用户原话 */
const EXTRACTION_RESULT = {
  cards: [
    {
      type: '偏好',
      text: '用户喜欢吃薯片',
      tags: ['薯片', '食物'],
      evidence: '我喜欢吃薯片',
      ctx: '',
      conflictWith: null,
    },
  ],
}

/** race 场景用：正文用「他」，对应用户本轮「我喜欢吃面包配可乐」 */
const EXTRACTION_HE = {
  cards: [
    {
      type: '偏好',
      text: '他喜欢吃面包',
      tags: ['面包', '食物'],
      evidence: '我喜欢吃面包',
      ctx: '',
      conflictWith: null,
    },
  ],
}

const CARD_COLA = {
  type: '偏好',
  text: '他喜欢喝可乐',
  tags: ['可乐', '饮料'],
  evidence: '我喜欢喝可乐',
  ctx: '',
  conflictWith: null,
}
const CARD_CHIPS = {
  type: '偏好',
  text: '他喜欢吃薯片',
  tags: ['薯片', '食物'],
  evidence: '我喜欢吃薯片',
  ctx: '',
  conflictWith: null,
}
/** 一条卡里被模型写成两句：应在写入前合并成一句 */
const CARD_INLINE_TWO = {
  type: '偏好',
  text: '他喜欢喝可乐。他喜欢吃薯片。',
  tags: ['可乐', '薯片'],
  evidence: '我喜欢喝可乐',
  ctx: '',
  conflictWith: null,
}
/** 维度区分：人际 / 我们 */
const CARD_MOM = {
  type: '人际',
  text: '他妈妈住在无锡',
  tags: ['妈妈', '无锡'],
  evidence: '我妈住在无锡',
  ctx: '',
  conflictWith: null,
}
const CARD_PROMISE = {
  type: '我们',
  text: '他和角色约好周五一起看电影',
  tags: ['约定', '电影'],
  evidence: '我们约好周五一起看电影',
  ctx: '',
  conflictWith: null,
}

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
  const browserPath = BROWSERS.find((candidate) => existsSync(candidate))
  if (!browserPath) {
    throw new Error('未找到 Edge/Chrome')
  }
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-repro-'))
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

  const consoleLines = []
  const requests = []
  let extractCalls = 0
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
      if (event.method === 'Runtime.consoleAPICalled') {
        const text = event.params.args
          .map((arg) => arg.value ?? arg.description ?? '')
          .join(' ')
        consoleLines.push(`[${event.params.type}] ${text}`)
      }
      if (event.method === 'Runtime.exceptionThrown') {
        consoleLines.push(`[exception] ${event.params.exceptionDetails.text} ${event.params.exceptionDetails.exception?.description ?? ''}`)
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
      const respondJson = (body) =>
        active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [...cors, { name: 'content-type', value: 'application/json' }],
          body: b64(JSON.stringify(body)),
        })
      const respondSse = (body) =>
        active.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [...cors, { name: 'content-type', value: 'text/event-stream' }],
          body: b64(body),
        })

      if (request.url.includes('/models')) {
        void respondJson({ data: [{ id: 'deepseek-flash' }] })
        return
      }
      if (request.url.includes('/user/balance')) {
        void respondJson({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] })
        return
      }
      let body = {}
      try {
        body = JSON.parse(request.postData ?? '{}')
      } catch {
        body = {}
      }
      const system = typeof body.system === 'string' ? body.system : ''
      const label = system.includes('记忆整理助手')
        ? 'extract'
        : system.includes('记忆检索助手')
          ? 'dimension'
          : system.includes('摘要助手')
            ? 'summary'
            : 'chat'
      requests.push({ label, thinking: body.thinking, tools: body.tools, system: system.slice(0, 40) })
      if (label === 'extract') {
        extractCalls += 1
        // 多轮/多维度场景：按第几次提取返回不同卡
        if (scenario === 'merge') {
          void respondSse(jsonSse({ cards: [extractCalls === 1 ? CARD_COLA : CARD_CHIPS] }))
          return
        }
        if (scenario === 'inline-merge') {
          void respondSse(jsonSse({ cards: [CARD_INLINE_TWO] }))
          return
        }
        if (scenario === 'dimensions') {
          void respondSse(
            jsonSse({ cards: [extractCalls === 1 ? CARD_MOM : CARD_PROMISE] })
          )
          return
        }
        if (scenario === 'persist') {
          void respondSse(jsonSse({ cards: [CARD_COLA] }))
          return
        }
        // race* 场景：把提取响应延迟 2.5s，期间模拟「界面刷新 / 用户改卡」
        if (scenario === 'race' || scenario === 'race-edit') {
          setTimeout(() => {
            void respondSse(jsonSse(EXTRACTION_HE))
          }, 2500)
          return
        }
        if (scenario === 'fenced') {
          void respondSse(
            chatSse(
              '好的，我整理一下：\n```json\n' + JSON.stringify(EXTRACTION_RESULT, null, 2) + '\n```'
            )
          )
          return
        }
        if (scenario === 'paraphrase') {
          void respondSse(
            jsonSse({
              cards: [
                {
                  type: '偏好',
                  text: '用户喜欢吃薯片',
                  tags: ['薯片'],
                  evidence: '用户喜欢吃薯片',
                  ctx: '',
                  conflictWith: null,
                },
              ],
            })
          )
          return
        }
        if (scenario === 'http400') {
          void active.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 400,
            responseHeaders: [...cors, { name: 'content-type', value: 'application/json' }],
            body: b64(
              JSON.stringify({
                error: { message: 'tools must not be empty', type: 'invalid_request_error' },
              })
            ),
          })
          return
        }
        if (scenario === 'alias') {
          void respondSse(
            chatSse(
              '好的，我整理一下：\n```json\n' +
                JSON.stringify({
                  cards: [
                    {
                      type: '饮食偏好',
                      text: '用户喜欢吃薯片',
                      tags: ['薯片'],
                      evidence: '我喜欢吃薯片',
                      ctx: '',
                      conflictWith: null,
                    },
                  ],
                }) +
                '\n```'
            )
          )
          return
        }
        if (scenario === 'he') {
          // 模型照抄提示词里的「用户」；要求卡片正文最终显示为「他」
          void respondSse(
            jsonSse({
              cards: [
                {
                  type: '偏好',
                  text: '用户喜欢吃面包',
                  tags: ['面包'],
                  evidence: '我喜欢吃面包',
                  ctx: '',
                  conflictWith: null,
                },
              ],
            })
          )
          return
        }
        if (scenario === 'empty') {
          void respondSse(jsonSse({ cards: [] }))
          return
        }
        void respondSse(jsonSse(EXTRACTION_RESULT))
        return
      }
      if (label === 'dimension') {
        void respondSse(jsonSse({ types: ['偏好'] }))
        return
      }
      if (label === 'summary') {
        void respondSse(chatSse('双方聊到用户喜欢吃薯片。'))
        return
      }
      void respondSse(chatSse('嗯，薯片啊，我记住了。'))
    })
    sessionRef = session

    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: 'https://api.deepseek.com/*' }],
    })
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Page.enable')
    await session.send('Page.navigate', { url: appUrl })
    await sleep(3500)

    const evaluate = async (expression) => {
      const result = await session.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (result.exceptionDetails) {
        consoleLines.push(`[eval-error] ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`)
      }
      return result.result?.value
    }
    const shot = async (name) => {
      const png = await session.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.data, 'base64'))
    }

    // 1) 设置 PIN + mock Key
    const pinFilled = await evaluate(`
      (() => {
        const inputs = Array.from(document.querySelectorAll('input'))
        if (inputs.length < 3) return 'inputs:' + inputs.length
        const set = (el, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
          el.dispatchEvent(new Event('input', { bubbles: true }))
        }
        set(inputs[0], 'mock-repro-mock-key')
        set(inputs[1], '123456')
        set(inputs[2], '123456')
        return 'ok'
      })()
    `)
    await sleep(300)
    await evaluate(`
      (function clickByText(text) {
        const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple]'))
        const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
        if (target) { target.click(); return true }
        return false
      })('创建')
    `)
    await sleep(2500)
    console.log('PIN:', pinFilled)

    // 2) 发一句带偏好信息的话
    const sendTextByScenario = {
      race: '我喜欢吃面包配可乐',
      'race-edit': '我喜欢吃面包配可乐',
      he: '我喜欢吃面包配可乐',
      merge: '我喜欢喝可乐',
      'inline-merge': '我喜欢喝可乐配薯片',
      dimensions: '我妈住在无锡',
      persist: '我喜欢喝可乐',
    }
    const sendText = sendTextByScenario[scenario] ?? '我喜欢吃薯片，你呢'
    const sent = await evaluate(`
      (function sendMessage(text) {
        const input = document.querySelector('textarea')
        if (!input) return 'no-input'
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return 'typed'
      })(${JSON.stringify(sendText)})
    `)
    await sleep(200)
    const clickedSend = await evaluate(`
      (function clickByLabel(text) {
        const nodes = Array.from(document.querySelectorAll('[aria-label]'))
        const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(text))
        if (target) { target.click(); return true }
        return false
      })('发送')
    `)
    console.log('send:', sent, 'clickSend:', clickedSend)

    if (scenario === 'race' || scenario === 'race-edit') {
      // 提取请求正处于 pending（延迟 2.5s）；此时模拟界面动作
      await sleep(900)
      if (scenario === 'race') {
        // 打开记忆页：会 loadCards，换来一个新数组引用（内容不变）
        const opened = await evaluate(`
          (function clickByText(text) {
            const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple], a'))
            const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
            if (target) { target.click(); return true }
            return false
          })('记忆')
        `)
        console.log('race: 提取期间打开记忆页(loadCards 刷新数组) =', opened)
      } else {
        // 用户真的改卡：直接往 roles/{id}/cards.json 追加一张手工卡
        const edited = await evaluate(`
          (async () => {
            const root = await navigator.storage.getDirectory()
            const rolesDir = await root.getDirectoryHandle('roles')
            for await (const [name, handle] of rolesDir.entries()) {
              if (handle.kind !== 'directory') continue
              const dir = await rolesDir.getDirectoryHandle(name)
              let file = null
              try { file = await dir.getFileHandle('cards.json') } catch { file = null }
              const payload = { cards: [], version: 1 }
              if (file) {
                const text = await (await file.getFile()).text()
                Object.assign(payload, JSON.parse(text))
              }
              payload.cards.push({
                id: 'manual-' + Date.now(), roleId: name, type: '日常',
                text: '用户改用别的名字称呼这个角色', tags: [], evidence: '',
                ctx: '', sourceMsgId: null, weight: 0.6, supersededBy: null,
                keep: false, createdAt: Date.now(), lastUsed: 0, enabled: true,
                unverified: false, archived: false,
              })
              const writable = await (file ?? (await dir.getFileHandle('cards.json', { create: true }))).createWritable()
              await writable.write(JSON.stringify(payload))
              await writable.close()
              return 'edited:' + name
            }
            return 'no-role'
          })()
        `)
        console.log('race-edit: 提取期间真的改卡 =', edited)
      }
    }

    // 等聊天结束 + 后台提取（提取是独立的第二次请求）
    await sleep(9000)

    // 多轮场景：第二轮再说一句，检验跨卡合并 / 维度区分
    if (scenario === 'merge' || scenario === 'dimensions') {
      const secondText = scenario === 'merge' ? '我喜欢吃薯片' : '我们约好周五一起看电影'
      await evaluate(`
        (function sendMessage(text) {
          const input = document.querySelector('textarea')
          if (!input) return 'no-input'
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          return 'typed'
        })(${JSON.stringify(secondText)})
      `)
      await sleep(200)
      await evaluate(`
        (function clickByLabel(text) {
          const nodes = Array.from(document.querySelectorAll('[aria-label]'))
          const target = nodes.find((node) => (node.getAttribute('aria-label') || '').includes(text))
          if (target) { target.click(); return true }
          return false
        })('发送')
      `)
      console.log('second turn sent:', secondText)
      await sleep(9000)
    }

    // 持久化场景：整页刷新（模拟关掉再打开），重新解锁后看卡片是否还在
    if (scenario === 'persist') {
      console.log('persist: 刷新页面（模拟关掉再打开）')
      await session.send('Page.navigate', { url: appUrl })
      await sleep(3500)
      const refilled = await evaluate(`
        (() => {
          const inputs = Array.from(document.querySelectorAll('input'))
          if (inputs.length === 0) return 'no-lock'
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inputs[0], '123456')
          inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
          return 'filled'
        })()
      `)
      await sleep(400)
      await evaluate(`
        (function clickByText(text) {
          const nodes = Array.from(document.querySelectorAll('button, [role="button"]'))
          const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
          if (target) { target.click(); return true }
          return false
        })('解锁')
      `)
      await sleep(2500)
      console.log('persist: 刷新后解锁 =', refilled)
      const sessionList = await evaluate('document.body.innerText.slice(0, 400)')
      console.log('persist: 刷新后首页文本 =', JSON.stringify(sessionList))
    }

    // 3) 打开记忆页
    await evaluate(`
      (function clickByText(text) {
        const nodes = Array.from(document.querySelectorAll('button, [role="button"], [data-ripple], a'))
        const target = nodes.find((node) => (node.textContent || '').trim().includes(text))
        if (target) { target.click(); return true }
        return false
      })('记忆')
    `)
    await sleep(1500)
    await shot('repro-memory')
    const memoryText = await evaluate('document.body.innerText.slice(0, 800)')

    // 4) 直接读 OPFS 里的 role.json / cards.json，确认是否落盘
    const opfs = await evaluate(`
      (async () => {
        const root = await navigator.storage.getDirectory()
        const result = {}
        const readDir = async (dir) => {
          const files = []
          for await (const [name, handle] of dir.entries()) {
            if (handle.kind === 'directory') {
              files.push({ name, kind: 'dir' })
            } else {
              const file = await handle.getFile()
              const text = await file.text()
              files.push({ name, kind: 'file', text: text.slice(0, 800) })
            }
          }
          return files
        }
        result.roles = await readDir(await root.getDirectoryHandle('roles'))
        for (const role of result.roles) {
          if (role.kind === 'dir') {
            const dir = await (await root.getDirectoryHandle('roles')).getDirectoryHandle(role.name)
            result[role.name] = await readDir(dir)
          }
        }
        return result
      })()
    `)

    console.log('=== CONSOLE ===')
    console.log(consoleLines.length ? consoleLines.join('\n') : '(none)')
    console.log('=== REQUESTS ===')
    console.log(JSON.stringify(requests, null, 1))
    console.log('=== MEMORY PAGE TEXT ===')
    console.log(memoryText)
    console.log('=== OPFS ===')
    console.log(JSON.stringify(opfs, null, 1))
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
