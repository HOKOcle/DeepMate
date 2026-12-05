import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()

const root = createRoot(document.getElementById('root') as HTMLElement)

// 自测页只在 ?selftest=1 时挂载，正常入口不加载它
if (new URLSearchParams(location.search).has('selftest')) {
  void import('./dev/selftest.js').then(({ SelfTest }) => {
    root.render(<SelfTest />)
  })
} else {
  root.render(<App />)
}
