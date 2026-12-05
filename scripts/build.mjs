/**
 * 跨平台构建脚本：先清空 dist，再以 production 模式跑 rspack。
 * 上游用的是 `rm -rf dist && NODE_ENV=production rspack build`，在 Windows 上不可用。
 * 这里直接调用 node_modules/.bin 下的入口，避开 PATH 与 shell 差异；
 * 子进程用 stdio: 'inherit'（不做管道捕获），避免受限环境下的管道限制。
 */
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
rmSync(path.resolve(root, 'dist'), { recursive: true, force: true })

const binary = path.resolve(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'rspack.CMD' : 'rspack'
)

// rspack.CMD 内部再调用 `node`；宿主环境可能没有把 node 放进 PATH，这里显式补上
const nodeDir = path.dirname(process.execPath)
const env = {
  ...process.env,
  NODE_ENV: 'production',
  PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ''}`,
}

const result = spawnSync(binary, ['build', '-c', 'rspack.config.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env,
  cwd: root,
})

if (result.error) {
  // eslint-disable-next-line no-console
  console.error(result.error)
}
process.exit(result.status ?? 1)
