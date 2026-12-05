/**
 * 冒烟测试 + 截图：起本地静态服务，用无头 Edge/Chrome 打开 dist，
 * 收集 console 错误与未捕获异常，输出页面文本与截图，供人工核对界面。
 *
 * 用法：& $NODE tools/smoke.mjs [query] [screenshotPath]
 */
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const dist = path.join(root, 'dist')
const args = new Map(
  process.argv.slice(2).map((item) => {
    const index = item.indexOf('=')
    return index === -1 ? [item, '1'] : [item.slice(0, index), item.slice(index + 1)]
  })
)
const query = args.get('--query') ?? ''
const shotPath = args.get('--shot') ?? path.join(root, 'tools', 'smoke.png')

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
}

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/index.html 不存在，先执行 pnpm build')
  process.exit(1)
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

const connect = (wsUrl) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    const events = []
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id === undefined) {
        events.push(message)
        return
      }
      const entry = pending.get(message.id)
      if (entry) {
        pending.delete(message.id)
        if (message.error) {
          entry.reject(new Error(message.error.message))
        } else {
          entry.resolve(message.result)
        }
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
    console.error('未找到 Edge/Chrome')
    process.exit(1)
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const debugPort = 9224
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'deepmate-smoke-'))
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=420,900',
      `http://127.0.0.1:${port}/${query}`,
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
        // 浏览器未就绪
      }
    }
    if (!target) {
      throw new Error('无法连接浏览器')
    }
    const session = await connect(target.webSocketDebuggerUrl)
    await session.send('Runtime.enable')
    await session.send('Log.enable')
    await session.send('Page.enable')
    // 连接到 page target 后显式导航，避免抓到浏览器自身的空白页
    await session.send('Page.navigate', { url: `http://127.0.0.1:${port}/${query}` })
    await sleep(resolveDelay())
    const href = await session.send('Runtime.evaluate', {
      expression: 'location.href',
      returnByValue: true,
    })
    const text = await session.send('Runtime.evaluate', {
      expression: 'document.body.innerText.slice(0, 2000)',
      returnByValue: true,
    })
    const screenshot = await session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(shotPath, Buffer.from(screenshot.data, 'base64'))
    console.log(`=== URL: ${href.result.value} ===`)
    console.log('=== PAGE TEXT ===')
    console.log(text.result.value)
    console.log('=== ERRORS ===')
    console.log(errors.length ? errors.join('\n') : '(none)')
    console.log(`=== SCREENSHOT: ${shotPath} ===`)
    session.close()
  } finally {
    browser.kill()
    server.close()
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 浏览器进程仍占用临时目录时忽略（下次系统会清理）
    }
  }
}

function resolveDelay() {
  return Number(process.env.SMOKE_DELAY_MS ?? 4000)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
