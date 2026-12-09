import type { Image, Link as LinkNode } from 'mdast'
import { memo, type MouseEvent, type ReactNode } from 'react'
import { viewerKindOf, viewerRouteForUrl } from '../../services/viewer/viewerTargets.js'
import { openUrlViewer } from '../viewer/viewerState.js'

const sanitizeUrl = (url: string) => {
  // 如果URL没有协议，添加默认的https协议
  if (url && !url.match(/^[a-zA-Z]+:\/\//) && !url.startsWith('mailto:')) {
    url = `https://${url}`
  }

  try {
    const parsedUrl = new URL(url)
    if (['http:', 'https:', 'mailto:'].includes(parsedUrl.protocol)) {
      return parsedUrl.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

/** 图片 / PDF / 文本链接在应用内看得到就内置看；其余（网页、办公文档）照旧交给系统 */
const openInternallyOnClick = (url: string | undefined) => (event: MouseEvent) => {
  if (!url) {
    return
  }
  const kind = viewerKindOf({ url })
  if (viewerRouteForUrl(url, kind) === 'internal') {
    event.preventDefault()
    openUrlViewer(url)
  }
}

export const Link = memo(function Link({
  node,
  children,
}: {
  node: LinkNode
  children: ReactNode
}) {
  // 页内锚点显示链接文字。
  if (node.url.startsWith('#')) {
    return children
  }

  // 邮件地址显示链接文字。
  if (node.url.startsWith('mailto:')) {
    return children
  }

  // URL 解析失败时 href 为空，链接文字仍可显示。
  const href = sanitizeUrl(node.url)

  return (
    <a
      href={href}
      title={node.title || undefined}
      target="_blank"
      rel="noreferrer"
      onClick={openInternallyOnClick(href)}
    >
      {children}
    </a>
  )
})

/** Markdown 图片显示为指向图片地址的链接 */
export function ImageAsLink({ node }: { node: Image }) {
  const url = sanitizeUrl(node.url)
  return (
    <a
      href={url}
      title={node.title ?? ''}
      target="_blank"
      rel="noreferrer"
      onClick={openInternallyOnClick(url)}
    >
      {url}
    </a>
  )
}
