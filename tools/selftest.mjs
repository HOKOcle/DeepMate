/**
 * 自测驱动（规格 §24–§26）：构建产物 → 本地静态服务 → 无头 Chromium（Edge/Chrome）→ CDP 读取结果。
 *
 * 用法（PowerShell）：
 *   pnpm build
 *   node tools/selftest.mjs
 *
 * 依赖：Node 内置 WebSocket（Node 22+）与 http，不需要 puppeteer。
 */
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')))
const dist = path.join(root, 'dist')

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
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
  '.map': 'application/json',
}

if (!existsSync(path.join(dist, 'index.html'))) {
  // eslint-disable-next-line no-console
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
  response.writeHead(200, { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream' })
  createReadStream(filePath).pipe(response)
})

const listen = () =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })

const cdp = async (port, pathName) => {
  const response = await fetch(`http://127.0.0.1:${port}${pathName}`)
  return response.json()
}

const connect = (wsUrl) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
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
        close: () => socket.close(),
      })
    })
  })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const main = async () => {
  const browserPath = BROWSERS.find((candidate) => existsSync(candidate))
  if (!browserPath) {
    // eslint-disable-next-line no-console
    console.error('未找到 Edge/Chrome')
    process.exit(1)
  }
  const port = await listen()
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'remember2-selftest-'))
  const debugPort = 9223
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--enable-precise-memory-info',
      '--js-flags=--expose-gc',
      '--window-size=900,900',
      `http://127.0.0.1:${port}/?selftest=1`,
    ],
    { stdio: 'ignore' }
  )

  try {
    let target = null
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await sleep(500)
      try {
        const targets = await cdp(debugPort, '/json/list')
        target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
        if (target) {
          break
        }
      } catch {
        // 浏览器还没起来
      }
    }
    if (!target) {
      throw new Error('无法连接浏览器调试端口')
    }
    const session = await connect(target.webSocketDebuggerUrl)
    await session.send('Runtime.enable')
    const evaluate = async (expression) => {
      const result = await session.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      return result.result?.value
    }
    let result = null
    for (let attempt = 0; attempt < 240; attempt += 1) {
      result = await evaluate('globalThis.__SELFTEST__ ?? null')
      if (result?.finished) {
        break
      }
      await sleep(1000)
    }
    console.log(JSON.stringify(result, null, 2))
    const outFile = process.argv.find((item) => item.startsWith('--out='))?.slice('--out='.length)
    if (outFile && result) {
      writeFileSync(outFile, JSON.stringify(result, null, 2))
    }
    session.close()
  } finally {
    browser.kill()
    server.close()
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 浏览器进程仍占用临时目录时忽略
    }
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error)
  process.exit(1)
})
