/**
 * 自测页（规格 §24–§26）：只在 `?selftest=1` 时挂载，不进入正常路由。
 *
 * 测试本身不依赖真实 API（本机没有可用的 Key），用合成消息驱动与生产完全相同的
 * store / 渲染 / 虚拟滚动路径：
 * 1) 连续生成 500 条消息：每帧追加一条，采样 JS 堆，观察是否持续增长；
 * 2) 反复开关「记忆」页 20 次：每次卸载后强制 GC，比较堆是否回到基线；
 * 3) 300 条以上会话滚动：统计帧间隔、长任务与渲染的 DOM 节点数。
 *
 * 结果写到 `window.__SELFTEST__`，由 tools/selftest.mjs 通过 CDP 读取。
 */
import { useEffect, useRef, useState } from 'react'
import { MessageList } from '../components/messages/MessageList.js'
import { MemoryPage } from '../components/memory/MemoryPage.js'
import type { AssistantMessage, Message, Session, UserMessage } from '../services/chat/types.js'
import { useCards } from '../services/memory/cards.js'
import type { MemoryCard } from '../services/companion/types.js'

type MemorySample = number

export type SelfTestResult = {
  finished: boolean
  /** 测试一：500 条消息 */
  messages500: {
    samples: MemorySample[]
    rendered: number[]
    stable: boolean
    peak: number
    tail: number
    /** 每条消息平均占用堆内存（字节） */
    bytesPerMessage: number
  }
  /** 测试二：记忆页 20 次开关 */
  memoryPage20: { baseline: number; after: number; samples: MemorySample[]; returned: boolean }
  /** 测试三：300 条滚动 */
  scroll300: {
    frames: number
    averageFrameMs: number
    p95FrameMs: number
    longTasks: number
    renderedMessages: number
    totalMessages: number
  }
  errors: string[]
}

const heap = (): number => {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
  return memory ? memory.usedJSHeapSize : 0
}

const collectGarbage = () => {
  const gc = (window as unknown as { gc?: () => void }).gc
  gc?.()
}

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))

const makeUser = (index: number): UserMessage => ({
  id: `u-${index}`,
  role: 'user',
  content: `第 ${index} 轮的提问，用来撑起一段不算短的中文内容。`,
  files: [],
  createdAt: Date.now() + index * 2,
})

const makeAssistant = (index: number): AssistantMessage => ({
  id: `a-${index}`,
  role: 'assistant',
  createdAt: Date.now() + index * 2 + 1,
  model: 'deepseek-flash',
  thinking: false,
  search: false,
  prefix: true,
  status: 'done',
  blocks: [
    {
      type: 'text',
      text: `第 ${index} 轮的回答。这里也放一段中等长度的中文，模拟真实回复的渲染成本。`,
    },
  ],
  regenCount: 0,
})

const makeMessages = (rounds: number): Message[] => {
  const messages: Message[] = []
  for (let index = 1; index <= rounds; index += 1) {
    messages.push(makeUser(index), makeAssistant(index))
  }
  return messages
}

const makeSession = (messages: Message[]): Session => ({
  id: 'selftest-chat',
  roleId: 'selftest-role',
  title: 'selftest',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages,
  // 不设 rootMessageId：按线性列表渲染（虚拟滚动与分支无关）
})

const makeCard = (index: number): MemoryCard => ({
  id: `card-${index}`,
  roleId: 'selftest-role',
  type: (['偏好', '日常', '人际', '我们', '经历', '目标', '沟通方式', '特性', '情绪支持'] as const)[
    index % 9
  ],
  text: `第 ${index} 条记忆，内容足够长以模拟真实卡片的渲染成本。`,
  tags: [],
  evidence: '',
  ctx: '',
  sourceMsgId: null,
  sourceChatId: null,
  weight: 0.6,
  supersededBy: null,
  keep: false,
  createdAt: Date.now(),
  lastUsed: 0,
  enabled: true,
  unverified: false,
  archived: false,
})

const noFooter = null

export const SelfTest = () => {
  const [result, setResult] = useState<SelfTestResult>({
    finished: false,
    messages500: { samples: [], rendered: [], stable: true, peak: 0, tail: 0, bytesPerMessage: 0 },
    memoryPage20: { baseline: 0, after: 0, samples: [], returned: false },
    scroll300: {
      frames: 0,
      averageFrameMs: 0,
      p95FrameMs: 0,
      longTasks: 0,
      renderedMessages: 0,
      totalMessages: 0,
    },
    errors: [],
  })
  const [messages, setMessages] = useState<Message[]>([])
  const [showMemory, setShowMemory] = useState(false)
  const startedRef = useRef(false)

  useEffect(() => {
    if (startedRef.current) {
      return
    }
    startedRef.current = true
    let cancelled = false
    const timer = { current: 0 as unknown as ReturnType<typeof setTimeout> }
    const cleanup = () => {
      cancelled = true
      clearTimeout(timer.current)
    }
    void (async () => {
      const errors: string[] = []
      const messages500 = {
        samples: [] as MemorySample[],
        rendered: [] as number[],
        stable: true,
        peak: 0,
        tail: 0,
        bytesPerMessage: 0,
      }
      const memoryPage20 = { baseline: 0, after: 0, samples: [] as MemorySample[], returned: false }
      const scroll300 = {
        frames: 0,
        averageFrameMs: 0,
        p95FrameMs: 0,
        longTasks: 0,
        renderedMessages: 0,
        totalMessages: 0,
      }

      // ---------- 测试一：连续生成 500 条消息 ----------
      try {
        setMessages([])
        collectGarbage()
        const rendered: number[] = []
        for (let round = 1; round <= 500; round += 1) {
          if (cancelled) {
            return
          }
          setMessages((previous) => [...previous, makeUser(round), makeAssistant(round)])
          // 每 2 轮等一帧，流式效果与真实生成接近
          if (round % 2 === 0) {
            await nextFrame()
          }
          if (round % 50 === 0) {
            collectGarbage()
            messages500.samples.push(heap())
            rendered.push(document.querySelectorAll('[data-message-role]').length)
          }
        }
        collectGarbage()
        await nextFrame()
        const tail = heap()
        messages500.samples.push(tail)
        rendered.push(document.querySelectorAll('[data-message-role]').length)
        const first = messages500.samples[0] ?? tail
        messages500.peak = Math.max(...messages500.samples)
        messages500.tail = tail
        messages500.rendered = rendered
        messages500.bytesPerMessage = Math.round((tail - first) / 450)
        // 稳定判据：① 虚拟滚动生效（渲染的消息数不随总数线性增长，500 条时仍 < 260）
        // ② 每条消息的净堆增长 < 60KB（数据本身要占内存，只排除泄漏式增长）
        messages500.stable =
          (rendered.at(-1) ?? 0) < 260 && messages500.bytesPerMessage < 60 * 1024
      } catch (error) {
        errors.push(`messages500: ${String(error)}`)
      }

      // ---------- 测试二：反复开关记忆页 20 次 ----------
      try {
        setMessages([])
        await nextFrame()
        collectGarbage()
        await nextFrame()
        memoryPage20.baseline = heap()
        useCards.setState({
          roleId: 'selftest-role',
          cards: Array.from({ length: 60 }, (_, index) => makeCard(index)),
          ready: true,
        })
        for (let index = 0; index < 20; index += 1) {
          setShowMemory(true)
          await nextFrame()
          await nextFrame()
          setShowMemory(false)
          await nextFrame()
          collectGarbage()
          memoryPage20.samples.push(heap())
        }
        collectGarbage()
        await nextFrame()
        memoryPage20.after = heap()
        memoryPage20.returned =
          memoryPage20.after <= Math.max(memoryPage20.baseline * 1.25, memoryPage20.baseline + 8 * 1024 * 1024)
      } catch (error) {
        errors.push(`memoryPage20: ${String(error)}`)
      }

      // ---------- 测试三：300 条以上会话滚动 ----------
      try {
        setMessages([])
        const longSession = makeSession(makeMessages(200))
        setMessages(longSession.messages)
        await nextFrame()
        await nextFrame()
        // 长任务统计只在支持 PerformanceObserver 的浏览器里有效
        let longTasks = 0
        let observer: PerformanceObserver | null = null
        if (typeof PerformanceObserver !== 'undefined') {
          try {
            observer = new PerformanceObserver((list) => {
              longTasks += list.getEntries().length
            })
            observer.observe({ entryTypes: ['longtask'] })
          } catch {
            observer = null
          }
        }
        const scroll = document.querySelector<HTMLElement>('[data-testid="message-list-scroll"]')
        const frames: number[] = []
        if (scroll) {
          const max = scroll.scrollHeight - scroll.clientHeight
          const step = Math.max(1, Math.floor(max / 120))
          let previous = await nextFrame()
          for (let offset = 0; offset <= max; offset += step) {
            scroll.scrollTop = offset
            const now = await nextFrame()
            frames.push(now - previous)
            previous = now
          }
        }
        observer?.disconnect()
        const sorted = [...frames].sort((a, b) => a - b)
        scroll300.frames = frames.length
        scroll300.averageFrameMs = frames.length
          ? Math.round((frames.reduce((sum, value) => sum + value, 0) / frames.length) * 100) / 100
          : 0
        scroll300.p95FrameMs = sorted.length
          ? Math.round(sorted[Math.floor(sorted.length * 0.95)] * 100) / 100
          : 0
        scroll300.longTasks = longTasks
        scroll300.renderedMessages = document.querySelectorAll('[data-message-role]').length
        scroll300.totalMessages = longSession.messages.length
      } catch (error) {
        errors.push(`scroll300: ${String(error)}`)
      }

      setResult({ finished: true, messages500, memoryPage20, scroll300, errors })
      ;(window as unknown as { __SELFTEST__?: SelfTestResult }).__SELFTEST__ = {
        finished: true,
        messages500,
        memoryPage20,
        scroll300,
        errors,
      }
    })()

    return cleanup
  }, [])

  const session = makeSession(messages)
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {showMemory ? <MemoryPage /> : null}
        {showMemory ? null : <MessageList session={session} streaming={false} footer={noFooter} />}
      </div>
      <pre
        data-testid="selftest-result"
        style={{ maxHeight: 180, overflow: 'auto', margin: 0, padding: 8, fontSize: 11 }}
      >
        {JSON.stringify(result)}
      </pre>
    </div>
  )
}
