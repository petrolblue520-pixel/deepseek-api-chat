/** Only attach to the current chat request. Never save formatting hints in history. */
export const VISUAL_PROMPT = [
  '已开启可视化。遵循用户要求的语言与格式。讲解结构、机制、空间关系或状态变化时，主动在相关段落就地配图，配简短说明。避免重复画同一内容，普通清单和算式保留文字。用以下 Markdown 围栏代码块，在正文直接画。布局容器均可在指令后写标题，子项另起一行缩进。',
  '结构、机制、层次、包含、叠放优先用 layout 块写布局代码，网页自动计算尺寸和坐标。单根，每行一个指令，每级缩进两个空格。容器 row 横排、col 竖排、stack 上下共边、strip 左右共边、overlap 错位重叠、group 标题 包含子项。叶子 box 文字、square 文字、circle 文字、hole 文字、label 文字、arrow 可选说明（横排向右，竖排向下）。例如：\n```layout\nrow\n  box 外存\n  arrow 读入\n  group 内存\n    stack\n      box 页 A\n      hole 空闲\n```',
  '简单连续方框、数组也可用 blocks 块，每行一层，同一行用 | 分格，紧贴共边。上下两个方框示例：\n```blocks\nA\nB\n```',
  '内存、地址空间、栈、页、磁盘分布用 memory 块。每行 地址范围或页号|内容，可加第三列映射目标。按顺序明确空洞，省略用 ...。例如：\n```memory\n0x0000-0x0FFF|代码页|页框 5\n0x1000-0x1FFF|未分配\n...\n第 N 页|栈\n```',
  '任意曲线、几何、复杂映射、精确坐标等用 svg 块，自由绘制完整静态 <svg viewBox="0 0 600 300">…</svg>。白底，用 rect/circle/path/line/polygon/text 等、内联 fill 和 stroke，深色字，文字避让，留边距。禁用脚本、外链、HTML、CSS、动画。',
  '仅知识分类或明确要求时才用 mermaid 的 mindmap。真正的流程、时序用 mermaid 的 flowchart 或 sequenceDiagram。不要用流程图排版物体。',
  '比较、趋势或占比用 chart 块，内容仅为严格 JSON，例如 {"type":"bar","title":"销量","unit":"件","labels":["一月","二月"],"values":[12,18]}。type 可选 bar、line、pie。2–30 个短标签，数值数组等长，饼图限 10 项非负数且总和大于 0。不要编造数据。',
].join('\n')

// Keep specialised guidance short and local to the relevant question, including follow-ups.
export function visualPromptFor(question: string) {
  const hints = [VISUAL_PROMPT]
  if (
    /内存|虚拟地址|地址空间|分页|页表|页框|页号|逻辑页|物理页|分配页|稀疏|磁盘|缓存|cache|memory|paging|page table/i.test(
      question
    )
  ) {
    hints.push(
      '涉及存储结构时，配 memory 布局图或 layout 关系图。分清未分配和未驻留。没有实际数据时标明示意。'
    )
  }
  if (/方框|方块|正方形|矩形|叠放|无缝|叠在|摞在|共边|贴合|stacked boxes/i.test(question)) {
    hints.push(
      '若要求画方框，请用 layout。上下无缝用 stack，左右共边用 strip，错位重叠用 overlap，嵌套用 group，正方形用 square。不要用 mermaid 排版。'
    )
  }
  return hints.join('\n')
}

export type ChartType = 'bar' | 'line' | 'pie'
export type ChartData = {
  type: ChartType
  title: string
  unit: string
  labels: string[]
  values: number[]
}

export function canShowPie(values: number[]) {
  return values.length <= 10 && values.every((v) => v >= 0) && values.some((v) => v > 0)
}

/** Restrict the data surface. No executable options, callbacks, or user-supplied SVG. */
export function parseChart(code: string): ChartData | null {
  if (code.length > 16384) {
    return null
  }
  try {
    const { type, title = '', unit = '', labels, values } = JSON.parse(code)
    if (
      (type !== 'line' && type !== 'bar' && type !== 'pie') ||
      typeof title !== 'string' ||
      title.length > 120 ||
      typeof unit !== 'string' ||
      unit.length > 24 ||
      !Array.isArray(labels) ||
      labels.length < 2 ||
      labels.length > 30 ||
      !labels.every((s) => typeof s === 'string' && s.trim() && s.length <= 80) ||
      !Array.isArray(values) ||
      labels.length !== values.length ||
      !values.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e100) ||
      (type === 'pie' && !canShowPie(values))
    ) {
      return null
    }
    return { type, title, unit, labels, values }
  } catch {
    return null
  }
}
