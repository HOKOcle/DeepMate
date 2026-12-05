/**
 * 模型输出的清洗（规格 §19「卡片 JSON 漏出到界面」对策）：
 * 预截断 + 落库前二次清洗，覆盖「好的，我整理一下：」和 ```json 包裹。
 */

const JSON_START = /[[{]/

/** 去掉 ```json ... ``` 包裹，只留里面的内容 */
export const stripCodeFence = (text: string): string => {
  const trimmed = text.trim()
  const fence = /^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/.exec(trimmed)
  return fence ? fence[1].trim() : trimmed
}

/** 去掉 JSON 之前的客套话：从第一个 { 或 [ 开始截断 */
export const truncateJsonPrefix = (text: string): string => {
  const match = JSON_START.exec(text)
  if (!match || match.index === 0) {
    return text.trim()
  }
  return text.slice(match.index).trim()
}

/**
 * 从一段可能夹带解释、代码块标记、或多段文本的回复里，截出第一个完整的 JSON 对象/数组。
 * 真实模型经常无视「只输出 JSON」：会先写「好的，我整理一下：」、套 ```json、或在 JSON 后面多写一段话；
 * 只按「第一个 { 到结尾」截断会把尾部的 ``` 一起带进去导致解析失败，这里按括号配对收口。
 */
export const extractJsonBlock = (text: string): string => {
  const match = JSON_START.exec(text)
  if (!match) {
    return text.trim()
  }
  const start = match.index
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === open) {
      depth += 1
    } else if (char === close) {
      depth -= 1
      if (depth === 0) {
        return text.slice(start, index + 1)
      }
    }
  }
  return text.slice(start).trim()
}

/** JSON 解析候选：原文、去代码块、括号配对截取，按顺序尝试 */
export const jsonCandidates = (text: string): string[] => {
  const values = [text.trim(), stripCodeFence(text), truncateJsonPrefix(text), extractJsonBlock(text)]
  return [...new Set(values.filter((value) => value !== ''))]
}

/** 界面展示前的清洗：模型把 JSON 直接吐在正文里时，整段丢弃；否则去掉包裹 */
export const cleanModelJsonLeak = (text: string): string => {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return text
  }
  return ''
}

/** 截断到指定长度，避免超长单条正文（规格 §6.2 单条 200 字） */
export const clampText = (text: string, max = 200): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`
