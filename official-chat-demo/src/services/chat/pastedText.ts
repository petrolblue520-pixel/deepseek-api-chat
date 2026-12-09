/**
 * 粘贴长文本转附件的纯逻辑。
 *
 * 用户往输入框里粘一大段（超过 300 字）会把输入框撑得没法用，这段文字改成一张 .txt 附件卡片；
 * 卡片上留一个「粘贴原文至输入框」的次级操作，点一下原文回到输入框，随时可以反悔。
 *
 * 这里只有字符串与 File 的计算，**不碰 DOM、不碰 React、不碰草稿 store**：
 * 阈值、粘贴落点、取名、去重、合并这几条口径都能在 Node 里直接断言
 * （见 _test/pasted-text.test.ts 与 _test/paste-into-draft.test.ts；组件只照 applyPaste 的结果调度）。
 */

/** 超过这个字数才转附件：按码点计（emoji / 生僻字算 1 字），300 字不转、301 字才转 */
export const PASTED_TEXT_THRESHOLD = 300

/** 文件名里不能出现的字符：Windows 与 POSIX 的禁用集取并集 */
const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/g

/** 控制字符：\p{Cc} 就是 C0 + C1（制表符、DEL 之类的残留都不许进文件名），
 *  写成 \u0000-\u001f 那种区间会被 lint 判成 no-control-regex，而 errors.ts 那份已经占了基线名额 */
const CONTROL_CHARS = /\p{Cc}/gu

/** 截断后的名字仍可能以点结尾，而 Windows 不接受以点开头的名字以外的「结尾多余点」 */
const TRAILING_DOTS = /\.+$/

/** 标题与兜底名都取不出来时的最后兜底（只在调用方传了空字符串时才会用到） */
const LAST_RESORT_NAME = 'pasted-text'

/**
 * 这段粘贴要不要转成附件：超过 300 码点（**严格大于**）且不是纯空白。
 * 纯空白就算超长也不转——粘一串空行还弹张卡片纯属添乱，保持浏览器默认粘贴即可。
 */
export const shouldAttachPastedText = (text: string): boolean =>
  text.trim() !== '' && Array.from(text).length > PASTED_TEXT_THRESHOLD

/** 一次粘贴的处置结果：输入框最后剩什么、这段粘贴有没有转成附件、光标停在哪个下标 */
export type PasteOutcome = {
  /** 粘贴之后输入框应有的文字 */
  text: string
  /** 这段粘贴改成了 .txt 附件：调用方要拦住默认粘贴，并把输入框覆写成 `text` */
  pastedAsFile: boolean
  /** 光标落点，DOM `selectionStart` / `selectionEnd` 的口径（UTF-16 下标，不是码点） */
  caret: number
}

/** 把外部传进来的选区下标收进 [0, length]：NaN 当 0，免得 slice 出没人预期的结果 */
const clampOffset = (value: number, length: number): number =>
  Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 0), length) : 0

/**
 * 粘贴的唯一判定入口：这次粘贴**进输入框**还是**转附件**，以及转附件之后输入框剩下什么。
 *
 * 转附件时按「选区被替换成空串」算 —— 用户选中一截再粘贴，本意就是拿粘贴的内容换掉这截；
 * 现在这截内容去了附件，选区里的原文就该消失（全选后粘贴 = 整段换掉）。插入点前后的文字
 * 一个都不许多动，光标落回插入点。
 *
 * 没转附件时 `text` 只是「浏览器默认插入之后的等价结果」，给离线断言核对用：组件在这个分支里
 * **什么都不做**（覆写输入框会打断撤销栈与输入法组字，默认行为才是最准的那份）。
 */
export const applyPaste = (
  current: string,
  selectionStart: number,
  selectionEnd: number,
  pasted: string
): PasteOutcome => {
  const from = clampOffset(selectionStart, current.length)
  const to = Math.max(from, clampOffset(selectionEnd, current.length))
  if (!shouldAttachPastedText(pasted)) {
    return {
      text: current.slice(0, from) + pasted + current.slice(to),
      pastedAsFile: false,
      caret: from + pasted.length,
    }
  }
  return {
    text: current.slice(0, from) + current.slice(to),
    pastedAsFile: true,
    caret: from,
  }
}

/** 首行 → 能当文件名的那截标题：裁首尾空白 → 去非法字符与控制字符 → 去结尾多余的点 → 截 24 码点 */
const titleOf = (text: string): string => {
  const firstLine = text.trim().split(/\r?\n/)[0] ?? ''
  const cleaned = firstLine
    .replace(ILLEGAL_NAME_CHARS, '')
    .replace(CONTROL_CHARS, '')
    .replace(TRAILING_DOTS, '')
    .trim()
  return Array.from(cleaned).slice(0, 24).join('').replace(TRAILING_DOTS, '').trim()
}

/** 与已有附件名撞名时补 (2)(3)…：只在真的重名时补，第一个仍是不带后缀的原名 */
const dedupeName = (base: string, existingNames: string[]): string => {
  const taken = new Set(existingNames)
  let index = 1
  for (;;) {
    const name = `${base}${index === 1 ? '' : `(${index})`}.txt`
    if (!taken.has(name)) {
      return name
    }
    index += 1
  }
}

/**
 * 粘贴文本的文件名：首行当标题，取不到用传入的兜底名（兜底名也走同一套清洗与截断），
 * 始终补 .txt，与现有草稿附件重名时补 (2)(3)…
 */
export const pastedTextFileName = (
  text: string,
  fallback: string,
  existingNames: string[]
): string => dedupeName(titleOf(text) || titleOf(fallback) || LAST_RESORT_NAME, existingNames)

/** 造这张附件：正文原样装进 File，MIME 固定纯文本，扩展名交给 pastedTextFileName 保证是 .txt */
export const buildPastedTextFile = (
  text: string,
  fallback: string,
  existingNames: string[]
): File =>
  new File([text], pastedTextFileName(text, fallback, existingNames), {
    type: 'text/plain;charset=utf-8',
  })

/**
 * 「粘贴原文至输入框」的合并规则：输入框是空的就直接放原文，
 * 已经打了字就把原文接在后面，中间空一行，不覆盖用户已经写下的东西。
 */
export const mergeRestoredText = (current: string, pasted: string): string =>
  current === '' ? pasted : `${current}\n\n${pasted}`
