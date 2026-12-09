/**
 * 「粘贴长文本转成 .txt 附件」的离线断言：pastedText.ts 是纯逻辑，Node 里直接跑，不碰 DOM。
 *
 * 钉住的口径：
 * 1. 阈值 300 字按**码点**计且**严格大于**：300 字照旧走浏览器默认粘贴，301 字才转附件；
 *    纯空白永远不转（粘一串空行还弹卡片纯属添乱）；
 * 2. emoji 与生僻字算 1 字：代理对不许被当成 2 字，否则阈值会提前一刀；
 * 3. 文件名取首行：裁首尾空白 → 去掉文件名非法字符与控制字符 → 截 24 码点 → 取不到用兜底名 → 始终补 .txt；
 * 4. 与草稿里已有的附件重名时补 (2)(3)…，不许和别人的卡片撞名；
 * 5. 「粘贴原文至输入框」不许吃掉用户已经打下的字：输入框空 → 直接放原文，非空 → 接在后面空一行；
 * 6. 造出来的 File：名字、MIME、字节数、回读正文都要与原文一致（正文不许被改一个字）。
 */
import {
  PASTED_TEXT_THRESHOLD,
  buildPastedTextFile,
  mergeRestoredText,
  pastedTextFileName,
  shouldAttachPastedText,
} from '../src/services/chat/pastedText.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error(`FAIL: ${message}`)
  }
  console.log(`  ok  ${message}`)
}

const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(Object.is(actual, expected), `${message}（实测 ${JSON.stringify(actual)}）`)

/** 造 n 个码点：故意用汉字（UTF-16 里也是 1 单元），顺手验证计数口径 */
const han = (n: number): string => '字'.repeat(n)

console.log('\n[pasted-text]')

// ---------- 1. 阈值边界：300 不转、301 才转 ----------
eq(PASTED_TEXT_THRESHOLD, 300, '阈值常量是 300 字')
eq(shouldAttachPastedText(han(299)), false, '299 字不转附件')
eq(shouldAttachPastedText(han(300)), false, '正好 300 字不转附件（严格大于）')
eq(shouldAttachPastedText(han(301)), true, '301 字才转附件')
eq(shouldAttachPastedText(''), false, '空串不转')
eq(shouldAttachPastedText('帮我看看这段'), false, '短文本不转（走浏览器默认粘贴）')

// ---------- 2. 纯空白：再长也不转 ----------
eq(shouldAttachPastedText(' '.repeat(400)), false, '400 个空格不算正文，不转附件')
eq(shouldAttachPastedText('\n\t \r\n'.repeat(80)), false, '换行 / 制表符混着粘也不转')
eq(shouldAttachPastedText('　'.repeat(400)), false, '全角空格同样不算正文')
eq(shouldAttachPastedText(`${' '.repeat(400)}谢`), true, '长空白里有一个实字就算正文')

// ---------- 3. 按码点计数：emoji 与生僻字算 1 字 ----------
eq(Array.from('😀'.repeat(301)).length, 301, '301 个 emoji 是 301 码点（UTF-16 长度是它的两倍）')
eq(shouldAttachPastedText('😀'.repeat(300)), false, '300 个 emoji 不转（代理对没被当成 2 字）')
eq(shouldAttachPastedText('😀'.repeat(301)), true, '301 个 emoji 才转附件')
eq(shouldAttachPastedText('𠀀'.repeat(300)), false, '300 个生僻字（U+20000）不转，同样按码点计')
eq(shouldAttachPastedText('𠀀'.repeat(301)), true, '301 个生僻字才转附件')

// ---------- 4. 取名：首行 / 清洗 / 截断 / 兜底 / 去重 ----------
eq(
  pastedTextFileName('强化学习实践作业\n这是一大段作业正文', '粘贴文本', []),
  '强化学习实践作业.txt',
  '取首行当标题、丢掉后面的正文，并补上 .txt'
)
eq(
  pastedTextFileName('   \n  第二行才是标题\n正文', '粘贴文本', []),
  '第二行才是标题.txt',
  '开头是空白时按裁过首尾之后的首行取名'
)
eq(
  pastedTextFileName('a/b:c*d?e"f<g>h|i\\j\tk 结尾', '粘贴文本', []),
  'abcdefghijk 结尾.txt',
  '文件名非法字符（\\ / : * ? " < > |）与制表符一律剔除'
)
eq(
  pastedTextFileName(`${'标题'.repeat(30)}\n正文`, '粘贴文本', []),
  `${'标题'.repeat(12)}.txt`,
  '标题超过 24 码点就截到 24 码点'
)
eq(
  pastedTextFileName('😀'.repeat(30), '粘贴文本', []),
  `${'😀'.repeat(24)}.txt`,
  '截断按码点下刀，不会把 emoji 截成半个'
)
eq(pastedTextFileName('   ', '粘贴文本', []), '粘贴文本.txt', '首行什么都没有时用传入的兜底名')
eq(
  pastedTextFileName('*** ??? <<<', '粘贴文本', []),
  '粘贴文本.txt',
  '首行被清洗成空串时同样回到兜底名'
)
eq(pastedTextFileName('   ', '坏/名:分', []), '坏名分.txt', '兜底名也走同一套非法字符清洗')
eq(
  pastedTextFileName('   ', '', []),
  'pasted-text.txt',
  '兜底名也是空的就落到内置兜底，不许产出一个叫「.txt」的文件'
)
eq(
  pastedTextFileName('标题', '粘贴文本', ['别的.txt']),
  '标题.txt',
  '与现有附件不重名时不补任何后缀'
)
eq(pastedTextFileName('标题', '粘贴文本', ['标题.txt']), '标题(2).txt', '与现有附件同名时补 (2)')
eq(
  pastedTextFileName('标题', '粘贴文本', ['标题.txt', '标题(2).txt']),
  '标题(3).txt',
  '连着撞名就一路补到 (3)'
)
eq(
  pastedTextFileName('   ', '粘贴文本', ['粘贴文本.txt']),
  '粘贴文本(2).txt',
  '走兜底名时也一样参与去重'
)

// ---------- 5. 放回输入框的合并规则：不许覆盖用户已经打下的字 ----------
eq(mergeRestoredText('', '原文'), '原文', '输入框是空的：直接放原文，前面不多一个空行')
eq(
  mergeRestoredText('我要问：', '原文'),
  '我要问：\n\n原文',
  '输入框已有内容：原文接在后面空一行，原话一个字都不动'
)
eq(mergeRestoredText('\n', '原文'), '\n\n\n原文', '只打了一个换行也算有内容：不替用户删东西')

// ---------- 6. 造出来的附件：名字 / MIME / 字节数 / 回读正文 ----------
export const pastedTextChecks = async (): Promise<void> => {
  console.log('\n[pasted-text] buildPastedTextFile')
  const text = `强化学习实践作业\n${'内容'.repeat(200)}😀`
  const file = buildPastedTextFile(text, '粘贴文本', [])
  eq(file.name, '强化学习实践作业.txt', '附件名取首行 + .txt')
  eq(file.type, 'text/plain;charset=utf-8', 'MIME 固定为带 charset 的 text/plain')
  eq(
    file.size,
    new TextEncoder().encode(text).length,
    '字节数 = 原文的 UTF-8 字节数（emoji 占 4 字节）'
  )
  eq(await file.text(), text, '回读的正文与原文一字不差')
  const again = buildPastedTextFile(text, '粘贴文本', [file.name])
  eq(again.name, '强化学习实践作业(2).txt', '同一段再粘一次不覆盖第一张卡片的名字')
  eq(await again.text(), text, '去重只改名字，正文仍是原文')
  console.log('\n[pasted-text] 全部通过\n')
}
