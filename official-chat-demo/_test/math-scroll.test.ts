/**
 * 公式溢出出口（§32）的离线断言：Node 里跑，不碰 DOM。
 *
 * 两块内容：
 * 1. `mathScroll.ts` 的纯函数边界穷举——「该不该出滑条」与「滑条画多长、摆在哪、拖到哪」这几笔账，
 *    包括脏读数（NaN / Infinity / 负数 / 0 宽）与滞回带；
 * 2. 新增的 CSS 与组件结构**不许把 §26 的 KaTeX 不变式弄坏**：任何新增规则都不许给 `.base`
 *    （或 `.katex`）一个会折行的属性。真浏览器侧的「不许叠字」由 _shots/katex-overlap-check.mjs 守。
 */
import {
  MATH_SCROLL_EDGE_PX,
  MATH_SCROLL_KEY_MIN_PX,
  MATH_SCROLL_MIN_THUMB_PX,
  MATH_SCROLL_RELEASE_PX,
  MATH_SCROLL_THRESHOLD_PX,
  mathHasMoreToRead,
  mathKeyboardScrollLeft,
  mathKeyboardStep,
  mathOverflowPx,
  mathScrollLeftFromPointer,
  mathThumbOffset,
  mathThumbWidth,
  nextMathScrollOverflow,
  shouldShowMathScroll,
} from '../src/components/markdown/mathScroll.js'
import { readFileSync } from 'node:fs'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}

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

console.log('\n[math-scroll] 溢出判定：阈值与脏读数')

assert(MATH_SCROLL_THRESHOLD_PX === 2, '阈值常量是 2px（scrollWidth 取整噪声 1px + 亚像素舍入 1px）')
assert(MATH_SCROLL_RELEASE_PX === 3, '滞回带宽是 3px（防滑条一闪一闪 / ResizeObserver 死循环）')
assert(MATH_SCROLL_MIN_THUMB_PX === 28, '滑块最小宽度 28px（手指够得着）')
assert(MATH_SCROLL_EDGE_PX === 1, '「滚到底」容差 1px')
assert(MATH_SCROLL_KEY_MIN_PX === 48, '键盘最小步长 48px')

// ---------- 溢出量：脏读数一律 0 ----------
assert(mathOverflowPx(100, 98) === 2, '溢出量 = scrollWidth - clientWidth（100 - 98 = 2）')
assert(mathOverflowPx(98, 100) === -2, '没溢出时溢出量是负数（不夹成 0，交给阈值判）')
assert(mathOverflowPx(100, 100) === 0, '一样宽 = 0')
assert(mathOverflowPx(Number.NaN, 100) === 0, 'scrollWidth 是 NaN → 0')
assert(mathOverflowPx(100, Number.NaN) === 0, 'clientWidth 是 NaN → 0')
assert(mathOverflowPx(Number.POSITIVE_INFINITY, 100) === 0, 'scrollWidth 是 Infinity → 0')
assert(mathOverflowPx(-5, 100) === 0, '负的 scrollWidth（脏读数）→ 0')
assert(mathOverflowPx(100, -1) === 0, '负的 clientWidth（脏读数）→ 0')
assert(mathOverflowPx(0, 0) === 0, '还没布局（0 × 0）→ 0')

// ---------- 该不该出滑条：边界穷举 ----------
assert(shouldShowMathScroll(102, 100) === false, '溢出恰好 = 阈值 2px → 不算溢出（严格大于才算）')
assert(shouldShowMathScroll(102.01, 100) === true, '溢出 2.01px → 出滑条')
assert(shouldShowMathScroll(103, 100) === true, '溢出 3px → 出滑条')
assert(shouldShowMathScroll(100, 100) === false, '完全装得下 → 不出滑条')
assert(shouldShowMathScroll(99, 100) === false, '比容器还窄 → 不出滑条')
assert(shouldShowMathScroll(0, 0) === false, '0 × 0（还没布局）→ 不出滑条')
assert(shouldShowMathScroll(Number.NaN, 100) === false, 'NaN 读数 → 不出滑条')
assert(shouldShowMathScroll(100, Number.NaN) === false, 'clientWidth NaN → 不出滑条')
assert(shouldShowMathScroll(1e9, 0) === true, '容器宽 0 而内容有宽 → 出滑条')
assert(shouldShowMathScroll(101, 100, 0) === true, '阈值传 0：1px 也算溢出')
assert(shouldShowMathScroll(100, 100, 0) === false, '阈值传 0：0 溢出仍然不算')
assert(shouldShowMathScroll(100, 90, 20) === false, '自定义大阈值：10px 溢出被吞掉')
assert(shouldShowMathScroll(101, 99, Number.NaN) === true, '阈值是 NaN → 退回 0，不退化成「全都算溢出」')

// ---------- 滞回：显示与收回用两条线 ----------
assert(nextMathScrollOverflow(false, 102, 100) === false, '未显示：2px 溢出仍不出')
assert(nextMathScrollOverflow(false, 103, 100) === true, '未显示：3px 溢出 → 出滑条')
assert(nextMathScrollOverflow(true, 106, 100) === true, '已显示：6px 溢出（> 2+3）→ 留着')
assert(nextMathScrollOverflow(true, 105, 100) === false, '已显示：恰好 5px = 2+3 → 收回（严格大于才留）')
assert(nextMathScrollOverflow(true, 103, 100) === false, '滞回带内（3px）：已显示的会收回，未显示的会出——两条线不同')
assert(nextMathScrollOverflow(true, 100, 100) === false, '已显示但已装得下 → 收回')
assert(nextMathScrollOverflow(true, Number.NaN, 100) === false, '脏读数不会让滑条赖着不走')
assert(
  nextMathScrollOverflow(false, 400, 350) === true && nextMathScrollOverflow(true, 400, 350) === true,
  '窄屏 390 列宽下 400px 的公式：出滑条并且稳定保持'
)

// ---------- 滑条几何 ----------
assert(mathThumbWidth(0, 100, 200) === 0, '槽宽 0（还没布局）→ 滑块 0，不画跳块')
assert(mathThumbWidth(300, 300, 300) === 300, '不溢出 → 滑块占满整条槽（等于没有可拖余量）')
assert(mathThumbWidth(300, 300, 600) === 150, '内容两倍宽 → 滑块一半长')
assert(mathThumbWidth(300, 300, 1000) === 90, '内容 3.33 倍宽 → 300×(300/1000)=90px')
assert(mathThumbWidth(300, 300, 100000) === 28, '极宽内容 → 卡在最小宽度 28px，不给手指一个隐形把手')
assert(mathThumbWidth(20, 20, 1000) === 20, '槽比最小滑块还窄 → 不超过槽宽')
assert(mathThumbWidth(300, 0, 600) === 300, 'clientWidth 0 → 退化成占满（脏读数不画小方块）')
assert(mathThumbWidth(300, 300, Number.NaN) === 300, 'scrollWidth NaN → 退化成占满')
assert(mathThumbWidth(300, Number.NaN, 600) === 300, 'clientWidth NaN → 退化成占满')
assert(mathThumbWidth(300, 300, 0) === 300, 'scrollWidth 0 → 退化成占满')
assert(mathThumbWidth(-10, 300, 600) === 0, '负的槽宽 → 0')

assert(mathThumbOffset(0, 100, 300, 100) === 0, 'scrollLeft=0 → 滑块贴左')
assert(mathThumbOffset(100, 100, 300, 100) === 200, '滚到底 → 滑块贴右（行程 = 300-100）')
assert(mathThumbOffset(50, 100, 300, 100) === 100, '滚一半 → 走一半行程')
assert(mathThumbOffset(500, 100, 300, 100) === 200, 'scrollLeft 越界 → 夹到右端')
assert(mathThumbOffset(-5, 100, 300, 100) === 0, 'scrollLeft 负 → 夹到左端')
assert(mathThumbOffset(50, 0, 300, 300) === 0, 'maxScroll 0 → 不动')
assert(mathThumbOffset(50, 100, 100, 100) === 0, '槽宽 = 滑块宽（没有行程）→ 不做除零，返回 0')
assert(mathThumbOffset(Number.NaN, 100, 300, 100) === 0, 'scrollLeft NaN → 0')

// ---------- 拖滑条 → 内容滚（双向同步的另一半） ----------
assert(mathScrollLeftFromPointer(0, 0, 300, 100, 100) === 0, '指针在槽最左 → scrollLeft 0')
assert(mathScrollLeftFromPointer(50, 0, 300, 100, 100) === 0, '指针落在「滑块中心 = 0」以内 → 夹到 0')
assert(mathScrollLeftFromPointer(150, 0, 300, 100, 100) === 50, '槽正中 → scrollLeft 正好一半')
assert(mathScrollLeftFromPointer(250, 0, 300, 100, 100) === 100, '滑块中心到槽右端 → 滚到底')
assert(mathScrollLeftFromPointer(1000, 0, 300, 100, 100) === 100, '指针甩出槽外 → 夹到最大')
assert(mathScrollLeftFromPointer(-10, 0, 300, 100, 100) === 0, '指针甩出左边界 → 夹到 0')
assert(mathScrollLeftFromPointer(250, 100, 300, 100, 100) === 50, '槽有左偏移（页面缩进 / 抽屉）→ 按 rect.left 平移')
assert(mathScrollLeftFromPointer(150, 0, 300, 100, 0) === 0, 'maxScroll 0 → 恒 0（不除零）')
assert(mathScrollLeftFromPointer(150, 0, 100, 100, 100) === 0, '没有可走行程 → 恒 0')
assert(mathScrollLeftFromPointer(Number.NaN, 0, 300, 100, 100) === 0, '指针 NaN → 0')

// ---------- 键盘 ----------
assert(mathKeyboardStep(0) === MATH_SCROLL_KEY_MIN_PX, '可视宽 0 → 用最小步长 48')
assert(mathKeyboardStep(100) === 60, '可视宽 100 → 60%（= 60px）')
assert(mathKeyboardStep(390) === Math.max(48, 390 * 0.6), '窄屏 390 → 234px')
assert(mathKeyboardStep(Number.NaN) === MATH_SCROLL_KEY_MIN_PX, 'NaN → 最小步长')
assert(mathKeyboardScrollLeft('ArrowRight', 0, 100, 300) === 100, '宽容器一步 180px 但夹在 maxScroll=100')
assert(mathKeyboardScrollLeft('ArrowRight', 0, 100, 100) === 60, '窄容器按 60px 走（不低于最小步长）')
assert(mathKeyboardScrollLeft('ArrowLeft', 30, 100, 100) === 0, '左方向键不会滚成负数')
assert(mathKeyboardScrollLeft('ArrowRight', 90, 100, 100) === 100, '右方向键不越过 maxScroll')
assert(mathKeyboardScrollLeft('Home', 70, 100, 100) === 0, 'Home 回最左')
assert(mathKeyboardScrollLeft('End', 70, 100, 100) === 100, 'End 到最右')
assert(mathKeyboardScrollLeft('PageDown', 0, 1000, 100) === 60, 'PageDown 同一步长')
assert(mathKeyboardScrollLeft('Tab', 50, 100, 100) === null, 'Tab 返回 null（必须放行，能走出公式区）')
assert(mathKeyboardScrollLeft('ArrowUp', 50, 100, 100) === null, 'ArrowUp 不归公式管（页面照常竖向滚）')
assert(mathKeyboardScrollLeft('ArrowRight', 50, 0, 100) === null, '没得可滚 → null，不吞键')
assert(mathKeyboardScrollLeft('End', 50, Number.NaN, 100) === null, 'maxScroll NaN → null')

// ---------- 右侧渐隐：还有内容没读到 ----------
assert(mathHasMoreToRead(0, 100, 200) === true, '起点 0 / 可视 100 / 内容 200 → 右边还有')
assert(mathHasMoreToRead(100, 100, 200) === false, '滚到底 → 遮罩灭')
assert(mathHasMoreToRead(99.5, 100, 200) === false, '差 0.5px 在 1px 容差内 → 算到底（整数取整不骗人）')
assert(mathHasMoreToRead(98, 100, 200) === true, '还差 2px → 仍算没读完')
assert(mathHasMoreToRead(0, 100, 100) === false, '不溢出 → 遮罩永远灭')
assert(mathHasMoreToRead(Number.NaN, 100, 200) === true, 'scrollLeft NaN → 按 0 处理（还有内容）')
assert(mathHasMoreToRead(0, Number.NaN, 200) === false, 'clientWidth NaN → 不亮遮罩')

// ---------- 新增 CSS 与结构：不许把 §26 的不变式弄坏 ----------
const markdown = readSource('src/components/markdown/markdown.css')
const mathFormula = readSource('src/components/markdown/MathFormula.tsx')
const hook = readSource('src/components/markdown/useMathScroll.ts')
const start = markdown.indexOf('公式溢出出口')
assert(start > 0, 'markdown.css 里找得到溢出出口那一段（新增段）')
const added = markdown.slice(start)
const rules: Array<{ selector: string; body: string }> = []
for (const match of added.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  rules.push({ selector: match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(), body: match[2] })
}
assert(rules.length >= 20, '新增段里至少有 20 条规则（读到了真实内容，不是空匹配）')
/** 某条规则里是否出现了「会打开折行」的属性 */
const wrapping = (body: string) =>
  /white-space\s*:\s*(normal|pre-wrap|break-spaces)/.test(body) ||
  /overflow-wrap\s*:/.test(body) ||
  /word-break\s*:/.test(body) ||
  /width\s*:\s*(auto|normal|max-content|fit-content)/.test(body)
const offenders = rules.filter(
  (rule) => /(^|[^-\w])\.base\b/.test(rule.selector) && wrapping(rule.body)
)
assert(offenders.length === 0, '新增规则里没有任何一条给 .base 打开折行 / 断字属性')
const katexOffenders = rules.filter(
  (rule) =>
    /\.katex\b/.test(rule.selector) &&
    /white-space\s*:\s*(normal|pre-wrap|break-spaces)/.test(rule.body)
)
assert(katexOffenders.length === 0, '新增规则里没有任何一条把 .katex 的 white-space 改回可折行')
const mediaSections = added.split('@media').slice(1)
assert(mediaSections.length >= 2, '新增段里有 @media（打印 + 减弱动效）')
assert(
  mediaSections.every((section) => !/\.base\b/.test(section)),
  '任何新增 @media 段里都不出现 .base（§26 的根因：不许按视口宽度改公式内部排版）'
)
assert(
  /\.ds-math-inline\[data-ds-math-overflow='1'\] > \.ds-math-viewport \{[^}]*overflow-x: auto/.test(
    added
  ),
  '行内公式溢出后拿到的出口是 overflow-x: auto（横向出口，不是折行）'
)
assert(
  /\.ds-math-inline\[data-ds-math-overflow='1'\] > \.ds-math-viewport \{[^}]*white-space: nowrap/.test(
    added
  ),
  '行内滚动容器自己也是 nowrap（出口方向只有一个）'
)
assert(
  !/\.ds-math-inline \{[^}]*overflow/.test(added),
  '不溢出的行内公式外壳没有任何 overflow 规则（默认形态零影响）'
)
assert(/\.ds-math-inline \{\s*display: inline;/.test(added), '不溢出时行内外壳是 display:inline（零布局位移的前提）')
assert(/\.ds-math-source \{\s*display: none;/.test(added), 'LaTeX 原文默认隐藏（不占位、不多一条杠）')
assert(
  /\.ds-math-track \{[\s\S]*?height: 14px/.test(added) && /\.ds-math-thumb \{[\s\S]*?height: 8px/.test(added),
  '滑条是常驻可见的（14px 槽 + 8px 把手），不是手机上平时看不见的覆盖式细条'
)
assert(
  /\.ds-math-track \{[\s\S]*?position: sticky/.test(added),
  '滑条 sticky 在滚动容器里（内容滚它不滚，且被 §19.4 认成横滚元素）'
)
assert(/\[data-ds-math-more='1'\] > \.ds-math-fade \{\s*opacity: 1/.test(added), '右侧渐隐由 data-ds-math-more 控制')
assert(/\.ds-math-fade \{[\s\S]*?pointer-events: none/.test(added), '渐隐遮罩不吃指针（不挡拖拽与选中）')
assert(
  /var\(--dsw-alias-[a-z0-9-]+\)/.test(rules.filter((rule) => rule.selector.includes('.ds-math-thumb')).map((rule) => rule.body).join('')),
  '滑块颜色用现有主题变量（深浅色都看得清，不硬编码颜色）'
)
assert(
  /\.ds-math-viewport:focus-visible \{[\s\S]*?outline: 2px solid var\(--dsw-alias-brand-text\)/.test(added),
  '键盘焦点环存在（可见 focus）'
)
const print = added.slice(added.indexOf('@media print'))
assert(/\.ds-math-track,[^}]*\n\s*\.ds-markdown \.ds-math-fade \{\s*display: none/.test(print), '打印不印滑条与遮罩')
assert(/\[data-ds-math-overflow='1'\] > \.ds-math-viewport \{\s*display: none/.test(print), '打印时溢出公式的渲染结果整条隐藏')
assert(/data-ds-math-overflow='1'\] > \.ds-math-source \{[\s\S]*?display: (inline|block)/.test(print), '打印时改用 LaTeX 原文（会自动折行，不会半截）')

// 组件结构：滑条必须在滚动容器**内部**，且 KaTeX 仍然是原样产物
assert(/className="ds-math-track"[\s\S]{0,80}className="ds-math-thumb"/.test(mathFormula),
  '组件渲出 .ds-math-track，且里面就是那个 .ds-math-thumb 把手')
for (const kind of ['katex-display ds-markdown-math ds-math-viewport', 'className="ds-math-viewport"']) {
  const viewportAt = mathFormula.indexOf(kind)
  const trackAt = mathFormula.indexOf('<MathTrack thumbRef={shell.thumbRef} />', viewportAt)
  const viewportCloseAt = mathFormula.indexOf('</span>', trackAt)
  assert(viewportAt > 0 && trackAt > viewportAt && viewportCloseAt > trackAt,
    '滑条写在滚动容器**内部**（' + kind.slice(0, 24) + '…）：sticky 原位 + §19.4 认得出横滚的前提')
}
assert(
  (mathFormula.match(/className="katex" dangerouslySetInnerHTML/g) || []).length === 2,
  '行内与行间的 .katex 仍是 KaTeX 原样产物（没有往里塞结构去动 .base）'
)
assert(!/["']\.base["']|className=["'][^"']*base/.test(mathFormula),
  '组件代码里不引用 KaTeX 内部零件（.base 的排版只由 katex.min.css + §26 那条规则决定）')
assert(/nextMathScrollOverflow\(/.test(hook) && /scrollWidth/.test(hook) && /clientWidth/.test(hook),
  '挂载层用真实测量 scrollWidth / clientWidth + 纯函数判定（不是按字符数猜）')
assert(/document\.fonts/.test(hook) && /loadingdone/.test(hook), '重测时机覆盖字体就绪（§26 的 fonts.ready 提前兑现坑）')
assert(/ResizeObserver/.test(hook), '宽度变化用 ResizeObserver 重测（不是每次 render 盲扫全文）')
assert(/pointerType === 'touch'/.test(hook), '手指拖内容交给原生横滚（顺带让 §19.4 的抽屉手势认出来让路）')
