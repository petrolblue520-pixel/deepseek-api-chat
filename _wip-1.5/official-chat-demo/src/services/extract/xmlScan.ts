/**
 * 一个够用的 XML 扫描器：只关心「元素树 + 文本节点」，不做校验、不建 DOM。
 *
 * 为什么不用浏览器现成的 `DOMParser`：
 * Node 侧没有 `DOMParser`。要么在断言里注入一个桩（**线上跑 A、断言跑 B 的假绿**），
 * 要么把同一份解析逻辑写两遍（迟早不一致）。所以这里自己扫一遍字节 → 同一份代码
 * 在浏览器、Web Worker 与 Node 断言里跑出同一个结果，才是真绿。
 * 需要的能力只有：元素 / 属性 / 文本节点 / 实体转义（`<` `>` `&` `"` `'` 与数字实体）、
 * 注释、CDATA、XML 声明与 DOCTYPE 忽略、命名空间前缀原样保留（`w:p` 就是名字）。
 */

export type XmlElement = {
  /** 含命名空间前缀的标签名，如 `w:p` */
  name: string
  attrs: Record<string, string>
  children: XmlChild[]
}

export type XmlText = { text: string }

export type XmlChild = XmlElement | XmlText

export const isElement = (child: XmlChild): child is XmlElement => 'name' in child

export const isText = (child: XmlChild): child is XmlText => !('name' in child)

const NAMED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}

/**
 * 实体解码：`&lt;` → `<`、`&#20013;` → `中`、`&#x4e2d;` → `中`。
 * 解坏的（`&foo;`、`&#xzz;`）原样留着 —— 文档抽取宁可多留两个字符，也不要抛异常。
 */
export const decodeXmlEntities = (value: string): string => {
  if (value.indexOf('&') < 0) {
    return value
  }
  return value.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]*);/g, (all, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        return all
      }
      try {
        return String.fromCodePoint(code)
      } catch {
        return all
      }
    }
    const named = NAMED_ENTITIES[body]
    return named === undefined ? all : named
  })
}

const parseAttributes = (source: string): Record<string, string> => {
  const attrs: Record<string, string> = {}
  let i = 0
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) {
      i += 1
    }
    let nameStart = i
    while (i < source.length && !/[\s=/>]/.test(source[i])) {
      i += 1
    }
    const name = source.slice(nameStart, i)
    if (!name) {
      i += 1
      continue
    }
    while (i < source.length && /\s/.test(source[i])) {
      i += 1
    }
    if (source[i] !== '=') {
      attrs[name] = ''
      continue
    }
    i += 1
    while (i < source.length && /\s/.test(source[i])) {
      i += 1
    }
    const quote = source[i]
    if (quote !== '"' && quote !== "'") {
      // 无引号属性（不合规但见过）：读到空白或 >
      nameStart = i
      while (i < source.length && !/[\s>]/.test(source[i])) {
        i += 1
      }
      attrs[name] = decodeXmlEntities(source.slice(nameStart, i))
      continue
    }
    const end = source.indexOf(quote, i + 1)
    const stop = end < 0 ? source.length : end
    attrs[name] = decodeXmlEntities(source.slice(i + 1, stop))
    i = stop + 1
  }
  return attrs
}

/**
 * 解析一段 XML，返回根元素列表（多个根也不报错，宽容读）。
 * 未闭合的标签在结尾按闭合处理；多余的闭合标签直接忽略 —— 我们要的是「尽量把字读出来」。
 */
export const parseXml = (source: string): XmlElement[] => {
  const roots: XmlElement[] = []
  const stack: XmlElement[] = []
  const attach = (element: XmlElement) => {
    const parent = stack[stack.length - 1]
    if (parent) {
      parent.children.push(element)
    } else {
      roots.push(element)
    }
  }
  const attachText = (text: string) => {
    const parent = stack[stack.length - 1]
    if (parent && text) {
      parent.children.push({ text })
    }
  }
  let i = 0
  const skipTo = (stop: string, from: number): number => {
    const end = source.indexOf(stop, from)
    return end < 0 ? source.length : end + stop.length
  }
  while (i < source.length) {
    const lt = source.indexOf('<', i)
    if (lt < 0) {
      attachText(decodeXmlEntities(source.slice(i)))
      break
    }
    if (lt > i) {
      attachText(decodeXmlEntities(source.slice(i, lt)))
    }
    if (source.startsWith('<!--', lt)) {
      i = skipTo('-->', lt + 4)
      continue
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9)
      attachText(source.slice(lt + 9, end < 0 ? source.length : end))
      i = end < 0 ? source.length : end + 3
      continue
    }
    if (source.startsWith('<?', lt)) {
      i = skipTo('?>', lt + 2)
      continue
    }
    if (source.startsWith('<!', lt)) {
      // DOCTYPE / 其它声明：读到与之配对的 '>'（内部可能有 [...] 块）
      const bracket = source.indexOf('[', lt)
      const closeBracket = bracket >= 0 && bracket < source.indexOf('>', lt) ? skipTo(']', bracket) : lt + 2
      i = skipTo('>', closeBracket)
      continue
    }
    if (source.startsWith('</', lt)) {
      const end = source.indexOf('>', lt)
      const stop = end < 0 ? source.length : end
      const name = source.slice(lt + 2, stop).trim()
      // 弹出到与之配对的开标签；配不上就忽略这个闭合标签（不让解析器整体崩）
      for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
        if (stack[depth].name === name) {
          stack.length = depth
          break
        }
      }
      i = stop + 1
      continue
    }
    // 开标签：找与 '>' 配对的结束位置（引号里的 '>' 不算）
    let j = lt + 1
    let quote = ''
    while (j < source.length) {
      const char = source[j]
      if (quote) {
        if (char === quote) {
          quote = ''
        }
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '>') {
        break
      }
      j += 1
    }
    const raw = source.slice(lt + 1, j)
    const selfClosing = raw.endsWith('/')
    const head = selfClosing ? raw.slice(0, -1) : raw
    const space = head.search(/\s/)
    const element: XmlElement = {
      name: (space < 0 ? head : head.slice(0, space)).trim(),
      attrs: space < 0 ? {} : parseAttributes(head.slice(space)),
      children: [],
    }
    if (element.name) {
      attach(element)
      if (!selfClosing) {
        stack.push(element)
      }
    }
    i = j + 1
  }
  return roots
}

/** 找第一个同名子元素 */
export const childOf = (element: XmlElement, name: string): XmlElement | undefined =>
  element.children.find((child): child is XmlElement => isElement(child) && child.name === name)

/** 全部同名直接子元素（顺序即文档顺序） */
export const childrenOf = (element: XmlElement, name: string): XmlElement[] =>
  element.children.filter((child): child is XmlElement => isElement(child) && child.name === name)

/** 属性读取（缺失返回空串） */
export const attrOf = (element: XmlElement, name: string): string => element.attrs[name] ?? ''

/** 后代里第一个同名元素（深度优先，文档顺序） */
export const descendantOf = (element: XmlElement, name: string): XmlElement | undefined => {
  for (const child of element.children) {
    if (!isElement(child)) {
      continue
    }
    if (child.name === name) {
      return child
    }
    const found = descendantOf(child, name)
    if (found) {
      return found
    }
  }
  return undefined
}

/** 后代里全部同名元素（文档顺序） */
export const descendantsOf = (element: XmlElement, name: string): XmlElement[] => {
  const out: XmlElement[] = []
  const walk = (node: XmlElement) => {
    for (const child of node.children) {
      if (!isElement(child)) {
        continue
      }
      if (child.name === name) {
        out.push(child)
      }
      walk(child)
    }
  }
  walk(element)
  return out
}

/** 元素内全部文本节点拼成一行（不插空格：中文段落里插空格会污染正文） */
export const textOf = (element: XmlElement): string => {
  let text = ''
  for (const child of element.children) {
    text += isText(child) ? child.text : textOf(child)
  }
  return text
}

/** 从一段 XML 直接取全部同名元素的文本（文档顺序） */
export const textsByTag = (source: string, name: string): string[] => {
  const out: string[] = []
  for (const root of parseXml(source)) {
    if (root.name === name) {
      out.push(textOf(root))
    }
    for (const found of descendantsOf(root, name)) {
      out.push(textOf(found))
    }
  }
  return out
}
