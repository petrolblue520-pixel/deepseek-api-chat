/**
 * 「粘贴」落点的离线断言（Node 里跑，不碰 DOM、不碰 React）。
 *
 * 钉住的口径：
 * 1. 转附件时输入框只把**选区换成空串**：用户已经敲的字、插入点前后的原文一个都不许多动，
 *    光标回到插入点 —— 空框粘贴 / 末尾追加 / 中间插入 / 选中一截 / 全选后粘贴逐条对；
 * 2. 阈值只有 pastedText.ts 那一份：PASTED_TEXT_THRESHOLD 字不转、多一个字才转，纯空白再长也不转；
 * 3. 没过阈值时 applyPaste 给的 text 等于「浏览器默认插入之后的等价结果」，
 *    而组件在这个分支里什么都不做（覆写会打断撤销栈与输入法组字，默认行为才是最准的那份）；
 * 4. **判定只有一个入口**：ChatInput.tsx 里不许再长出第二份阈值或第二套拼接
 *    （阈值常量、length > 300 这类判据、shouldAttachPastedText 调用都不许回到组件里）；
 * 5. 退路不变：转附件之后点「粘贴原文至输入框」仍走 mergeRestoredText，原文能整段回到输入框。
 */
import { readFileSync } from 'node:fs'
import {
  PASTED_TEXT_THRESHOLD,
  applyPaste,
  mergeRestoredText,
  shouldAttachPastedText,
} from '../src/services/chat/pastedText.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(Object.is(actual, expected), message + '（实测 ' + JSON.stringify(actual) + '）')

/** 整体比对落点三元组：text / pastedAsFile / caret 三个字段一起对，错了全打出来 */
type Outcome = { text: string; pastedAsFile: boolean; caret: number }
const eqShape = (actual: Outcome, expected: Outcome, message: string) =>
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    message + '（实测 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）'
  )

/** 从离线断言的运行目录（official-chat-demo）读源文件；读不到直接红——静默跳过等于没守卫 */
const readSource = (relative: string): string => {
  const candidates = [relative, '../' + relative, 'official-chat-demo/' + relative]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8')
    } catch {
      // 换下一个候选路径
    }
  }
  throw new Error('FAIL: 读不到 ' + relative + '（离线断言要在 official-chat-demo 目录下跑）')
}

/** 造 n 个码点：汉字在 UTF-16 里也是 1 单元，与 DOM selectionStart 的口径对得上 */
const han = (n: number): string => '字'.repeat(n)
/** 刚过阈值一档：转附件 */
const LONG = han(PASTED_TEXT_THRESHOLD + 1)
/** 差一个字那一档：不转附件 */
const SHORT = han(PASTED_TEXT_THRESHOLD)
const BLANKS = ' '.repeat(PASTED_TEXT_THRESHOLD + 100)

export const pasteIntoDraftChecks = (): void => {
  console.log('\n[paste-into-draft] applyPaste 的落点')

  // ---------- 1. 空框粘贴：附件归附件，输入框一个字都不许留 ----------
  eqShape(applyPaste('', 0, 0, LONG), { text: '', pastedAsFile: true, caret: 0 }, '空框粘长文：输入框剩空串、转附件、光标在 0')
  eq(applyPaste('', 0, 0, LONG).text.includes(LONG), false, '空框粘长文：输入框里不许残留这段粘贴内容')

  // ---------- 2. 末尾追加：已敲的字一个都不许被清掉 ----------
  eqShape(
    applyPaste('前面已经敲了这些', 8, 8, LONG),
    { text: '前面已经敲了这些', pastedAsFile: true, caret: 8 },
    '末尾粘长文：已敲的字全留着，光标仍在末尾'
  )

  // ---------- 3. 中间插入：插入点前后都留着，光标停在插入点 ----------
  eqShape(
    applyPaste('头一段尾一段', 4, 4, LONG),
    { text: '头一段尾一段', pastedAsFile: true, caret: 4 },
    '中间粘长文：插入点前后的原文都留着'
  )
  eqShape(
    applyPaste('头一段尾一段', 3, 3, SHORT),
    { text: '头一段' + SHORT + '尾一段', pastedAsFile: false, caret: 3 + SHORT.length },
    '中间粘短文：与浏览器默认插入逐字节等价，光标落在插入内容之后'
  )

  // ---------- 4. 选中一截再粘贴：该替换就替换，只吃掉选区那一截 ----------
  eqShape(
    applyPaste('一二三四五', 1, 4, LONG),
    { text: '一五', pastedAsFile: true, caret: 1 },
    '选中中间三格再粘长文：只让选区那截让位，前后各留一格'
  )

  // ---------- 5. 全选后粘贴：整段让位（默认行为同样是替换） ----------
  eqShape(
    applyPaste('整段旧内容', 0, 5, LONG),
    { text: '', pastedAsFile: true, caret: 0 },
    '全选后粘长文：旧内容按替换语义让位，输入框剩空串'
  )

  // ---------- 6. 阈值上下各差一个字：与 pastedText.ts 同一条判定 ----------
  eq(applyPaste('', 0, 0, SHORT).pastedAsFile, false, PASTED_TEXT_THRESHOLD + ' 字不转附件')
  eq(applyPaste('', 0, 0, LONG).pastedAsFile, true, PASTED_TEXT_THRESHOLD + 1 + ' 字才转附件')
  eq(applyPaste('', 0, 0, SHORT).text, SHORT, '不转附件时输入框拿到的就是这段短文本')
  eq(shouldAttachPastedText(SHORT), applyPaste('', 0, 0, SHORT).pastedAsFile, '短文这一档两条判定口径一致')
  eq(shouldAttachPastedText(LONG), applyPaste('', 0, 0, LONG).pastedAsFile, '长文这一档两条判定口径一致')
  eq(applyPaste('', 0, 0, BLANKS).pastedAsFile, false, '纯空白再长也不转附件')
  eq(applyPaste('已有', 2, 2, BLANKS).text, '已有' + BLANKS, '纯空白走默认插入，不吞已敲的字')

  // ---------- 7. 越界 / 倒序 / NaN 的选区：只许夹紧，不许顺手吞掉整框 ----------
  eqShape(applyPaste('ABCD', 2, 1, LONG), { text: 'ABCD', pastedAsFile: true, caret: 2 }, '倒序选区按起点算，前后文字不吞')
  eqShape(applyPaste('ABCD', -5, -1, LONG), { text: 'ABCD', pastedAsFile: true, caret: 0 }, '负下标夹到 0')
  eqShape(applyPaste('ABCD', 9, 99, LONG), { text: 'ABCD', pastedAsFile: true, caret: 4 }, '超出长度的下标夹到末尾')
  eqShape(applyPaste('ABCD', NaN, NaN, LONG), { text: 'ABCD', pastedAsFile: true, caret: 0 }, 'NaN 下标按 0 处理，不产出乱光标')
  eqShape(
    applyPaste('😀中😀文', 2, 2, LONG),
    { text: '😀中😀文', pastedAsFile: true, caret: 2 },
    '含 emoji 时按 UTF-16 下标（与 DOM selectionStart 同口径），代理对不会被劈开'
  )

  // ---------- 8. 纯函数没有状态：同一段粘两次结果一样（不去重就建立在这上面） ----------
  eq(
    JSON.stringify(applyPaste('问：', 2, 2, LONG)),
    JSON.stringify(applyPaste('问：', 2, 2, LONG)),
    '同参数两次调用结果完全一致（无状态，不去重）'
  )

  // ---------- 9. 退路不变：转附件之后还能把原文整段放回来 ----------
  // 全选后粘贴那一格输入框会被清空，这时点卡片上的「粘贴原文至输入框」必须拿回整段原文
  eq(
    mergeRestoredText(applyPaste('整段旧内容', 0, 5, LONG).text, LONG),
    LONG,
    '整段让位给附件之后点「粘贴原文至输入框」：输入框原样拿回原文'
  )
  eq(
    mergeRestoredText(applyPaste('我要问：', 2, 2, LONG).text, '另一段原文'),
    '我要问：\n\n另一段原文',
    '放回时的合并规则没被改动：已有内容在后面，中间空一行'
  )

  // ---------- 10. 源码守卫：判定只有 applyPaste 一个入口 ----------
  console.log('\n[paste-into-draft] 源码守卫')
  const component = readSource('src/components/chatInput/ChatInput.tsx')
  const moduleSource = readSource('src/services/chat/pastedText.ts')
  const pasteAt = component.indexOf('onPaste={(event) =>')
  assert(pasteAt >= 0, 'ChatInput.tsx 里有 onPaste 处理器')
  const pasteEnd = component.indexOf('\n          }}', pasteAt)
  assert(pasteEnd > pasteAt, 'onPaste 处理器的边界找得到（改了缩进就来看这条）')
  const region = component.slice(pasteAt, pasteEnd)

  assert(!/PASTED_TEXT_THRESHOLD/.test(component), '组件里不许出现阈值常量')
  assert(!/shouldAttachPastedText/.test(component), '组件里不许再调 shouldAttachPastedText（判定只走 applyPaste）')
  assert(!/\b30[01]\b/.test(component), '组件里不许出现 300 / 301 这类阈值数字')
  assert(!/\.length\s*(?:>|<)=?\s*[1-9]/.test(component), '组件里不许出现「length 跟非零数字比大小」的第二份判据')
  assert(!/\.length\s*(?:>|<)=?\s*[A-Z][A-Z_0-9]{2,}/.test(component), '组件里不许出现「length 跟常量比大小」的第二份判据')
  eq(component.split('applyPaste(').length - 1, 1, '组件里 applyPaste 只有一次调用')
  assert(/if \(!outcome\.pastedAsFile\) \{\s*return\s*\}/.test(region), '没过阈值就直接 return：短文本粘贴一个字节都不许多做')
  const decision = region.slice(region.indexOf('if (!outcome.pastedAsFile)'))
  assert(decision.indexOf('ensureApiKey()') >= 0, '「能不能收」这道闸仍然排在拦默认行为之前')
  assert(
    decision.indexOf('event.preventDefault()') > decision.indexOf('ensureApiKey()'),
    '转附件这条分支在闸门之后拦住默认粘贴（这次的缺陷根因）'
  )
  assert(
    decision.indexOf('event.preventDefault()') < decision.indexOf('setDraftText(sessionId, outcome.text)'),
    '先 preventDefault，再按纯函数给的结果覆写输入框'
  )
  assert(/acceptFiles\(\s*\[buildPastedTextFile\(pasted/.test(decision), '拦住默认粘贴之后照旧造这张 txt 附件')
  assert(!decision.includes('mergeRestoredText'), '「粘贴原文至输入框」那条退路没被卷进粘贴分支')
  assert(component.includes('mergeRestoredText(draft.text, pasted)'), '退路仍然走 mergeRestoredText，语义未改')
  assert(
    /useLayoutEffect\(\(\) => \{\s*const position = pendingCaretRef\.current/.test(component),
    '光标由布局副作用在受控 value 落到 DOM 之后定点'
  )
  assert(/pendingCaretRef\.current = outcome\.caret/.test(decision), '粘贴分支把纯函数给的光标交给布局副作用')

  eq(moduleSource.split('export const applyPaste').length - 1, 1, 'pastedText.ts 里 applyPaste 只有一份')
  eq(moduleSource.split('PASTED_TEXT_THRESHOLD = ').length - 1, 1, '阈值常量只声明一处')
  eq(moduleSource.split('Array.from(text).length > PASTED_TEXT_THRESHOLD').length - 1, 1, '「过阈值」的比较全库只有一处')
  console.log('\n[paste-into-draft] 全部通过\n')
}
