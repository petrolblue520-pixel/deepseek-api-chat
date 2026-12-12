// SVG is displayed only as an isolated image. Rebuild the static drawing with a small
// set of primitives. Do not mount model markup in the page, even for the expanded view.
const svgNS = 'http://www.w3.org/2000/svg'
const tags = new Set(
  'svg g title desc rect circle ellipse path line polyline polygon text tspan defs marker linearGradient radialGradient stop'.split(
    ' '
  )
)
const attrs = new Set(
  (
    'viewBox width height x y x1 x2 y1 y2 dx dy rx ry r cx cy d points transform ' +
    'fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity ' +
    'font-family font-weight font-size font-style text-anchor dominant-baseline alignment-baseline letter-spacing ' +
    'id marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient offset stop-color stop-opacity gradientUnits'
  ).split(' ')
)

export function staticSvg(code: string) {
  if (code.length > 65536 || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(code)) {
    return null
  }
  const source = new DOMParser().parseFromString(code.trim(), 'image/svg+xml').documentElement
  if (source.tagName !== 'svg' || source.getElementsByTagName('*').length > 600) {
    return null
  }
  const build = (node: Element, depth: number): Element | null => {
    if (depth > 24 || !tags.has(node.tagName) || (depth && node.tagName === 'svg')) {
      return null
    }
    const out = document.createElementNS(svgNS, node.tagName)
    for (const attr of Array.from(node.attributes)) {
      if (!attrs.has(attr.name)) {
        continue
      }
      const value = attr.value.trim()
      if (/url\s*\(/i.test(value) && !/^url\(#[\w-]+\)$/.test(value)) {
        return null
      }
      if (/[\\<>;{}]|\/\*/.test(value)) {
        return null
      }
      out.setAttribute(attr.name, value)
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out.append(child.textContent ?? '')
      } else if (child instanceof Element) {
        const clean = build(child, depth + 1)
        if (!clean) {
          return null
        }
        out.append(clean)
      }
    }
    return out
  }
  const svg = build(source, 0)
  if (!svg || !svg.childElementCount) {
    return null
  }
  const dimension = (name: string) => Number(svg.getAttribute(name)?.replace(/px$/, ''))
  const box = svg
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number) ?? [0, 0, dimension('width'), dimension('height')]
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) {
    return null
  }
  svg.setAttribute('viewBox', box.join(' '))
  svg.removeAttribute('width')
  svg.removeAttribute('height')
  const xml = new XMLSerializer().serializeToString(svg)
  return {
    src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml),
    title: svg.querySelector('title')?.textContent || '',
  }
}
