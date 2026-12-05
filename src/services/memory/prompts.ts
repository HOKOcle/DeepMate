/**
 * 记忆/摘要相关的中文提示词常量（规格 §6.2 / §6.3 / §8）。
 *
 * 提示词直接写中文常量，不走 i18n：模型指令与界面语言无关，且中文指令对中文语料的约束更稳。
 */
import { CARD_TYPES } from '../companion/types.js'

/** 九个维度名，拼接后用于提示词 */
export const DIMENSION_LIST = CARD_TYPES.join('、')

/** 记忆提取（规格 §6.2）：输入只有本轮原话与同角色已有卡正文 */
export const EXTRACTION_SYSTEM = `你是记忆整理助手。只阅读「用户本轮原话」，从中抽取关于用户本人的事实，整理成记忆卡。

维度只能从这九个里选：${DIMENSION_LIST}。
- 人际：用户身边的人（家人、朋友）
- 我们：用户与角色之间的事（约定、争执、共同经历）
「人际」和「我们」必须分开。

硬性要求：
1. 每次最多 6 条；每条正文不超过 200 字。**正文里不许出现「用户」二字**，一律写「他」「他的」。写「他喜欢吃薯片」，不许写「用户喜欢吃薯片」。
2. 不要只记情绪强烈的，平淡的生活事实更重要，因为出现频率更高、更值得记。喜好、厌恶、作息、住址、习惯、计划这类小事都要记（例如「喜欢吃薯片」）。
3. evidence 必须是「用户本轮原话」里连续的一段，逐字复制、原文照抄（保留「我」「你」等原词），不得改写成「用户」、不得概括或拼接。
4. ctx 只记当时能观察到的样子（例如「那天他话很少，说得很慢」），不记推测的情绪（例如「他很难过」）；日常琐事可以留空。
5. tags 给 2 到 4 个短词（如「辣」「食物」），不要长句。
6. 如果用户改口、与已有卡片冲突，把那张旧卡的 id 填进 conflictWith；没有冲突填 null。内容重复就不要重复新建。
7. type 只能写：${DIMENSION_LIST}（九个词之一，不要加「类」「方面」等后缀）。
8. 没有值得记的内容就输出 {"cards":[]}。
9. 同一维度的同类事实合成一句话，主语不重复：写「他喜欢喝可乐、吃薯片」，不要写「他喜欢喝可乐。他喜欢吃薯片。」那种两句拼在一起的写法。

只输出一个 JSON 对象本身：不要任何解释、不要前后说明、不要 \`\`\`json 代码块：
{"cards":[{"type":"偏好","text":"...","tags":["..."],"evidence":"...","ctx":"","conflictWith":null}]}`

/** 记忆提取的用户消息：本轮原话 + 同角色同维度已有卡正文 */
export const extractionInput = (question: string, existingCards: string): string =>
  existingCards
    ? `用户本轮原话：\n${question}\n\n已有记忆卡（格式：id｜维度｜正文；冲突时把 id 填进 conflictWith）：\n${existingCards}`
    : `用户本轮原话：\n${question}\n\n已有记忆卡：无`

/** 读取维度判断（规格 §6.3）：输入只有本轮发言 + 九个维度名，不给记忆正文 */
export const DIMENSION_SYSTEM = `你是记忆检索助手。判断要回答用户这句话，需要参考哪些记忆维度。
可选维度：${DIMENSION_LIST}
只输出 JSON：{"types":["偏好"]}
要求：最多 3 个，按相关度从高到低；只写维度名；不确定就输出 {"types":["沟通方式"]}。`

export const dimensionInput = (question: string): string => `用户这句话：\n${question}`

/** 原文检索无结果时的明确告知（规格 §6.5） */
export const NO_RECORD_LINE = '没有检索到相关记录。'

/** 原文与卡片冲突时以原文为准（规格 §6.5） */
export const RAW_PRECEDENCE_LINE = '以上原文与记忆冲突时，以原文为准。'

/** 提示模型可自行追加检索（工具循环由 store 执行） */
export const SEARCH_HISTORY_TOOL_LINE =
  '如果需要更早的原话，可以调用 search_history(keyword) 工具再查一次。'

/** 长对话摘要（规格 §8）：单独存放，不混入记忆卡 */
export const SUMMARY_SYSTEM = `你是对话摘要助手。把给定的较早对话压缩成一段事实摘要，供角色之后回忆时参考。

要求：
1. 以第三人称写，200 到 400 字，不分点、不写标题、不写代码块。
2. 只保留重要事实、约定、用户说过的事与双方关系的变化；不编造、不评价、不给建议。
3. 保留用户用过的具体说法（例如「桂花味太甜」），不要概括成空话。
4. 只输出摘要正文。`

/** 摘要用户消息：已有摘要 + 本次需要合并的对话 */
export const summaryInput = (existing: string, dialogue: string): string =>
  existing
    ? `已有摘要（之前更早的对话）：\n${existing}\n\n本次需要合并进来的对话：\n${dialogue}`
    : `本次需要合并的对话：\n${dialogue}`
