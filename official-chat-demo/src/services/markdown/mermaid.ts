type Mermaid = typeof import('mermaid').default

function diagramTheme(dark: boolean) {
  const text = dark ? '#edf3ff' : '#192946'
  const branches = dark
    ? ['#354d7e', '#255953', '#614479', '#705332', '#684057']
    : ['#d6e5ff', '#c2efe6', '#e8d9ff', '#ffe7c2', '#ffd9e6']
  const variables: Record<string, string> = {
    primaryColor: branches[0],
    primaryBorderColor: dark ? '#91b6ff' : '#749bec',
    primaryTextColor: text,
    lineColor: dark ? '#b2c4e2' : '#667991',
    git0: '#436dea',
    gitBranchLabel0: '#ffffff',
  }
  for (let i = 1; i <= 12; i++) {
    variables['cScale' + i] = branches[(i - 1) % branches.length]
    variables['cScaleLabel' + i] = text
  }
  return variables
}

let mermaidPromise: Promise<Mermaid> | null = null
let renderQueue = Promise.resolve()
let nextId = 0

const loadMermaid = () => {
  mermaidPromise ??= import('mermaid')
    .then((module) => module.default)
    .catch((error: unknown) => {
      mermaidPromise = null
      throw error
    })
  return mermaidPromise
}

/** 转义图片标签，对同一图中的全部标签生效。 */
const sanitizeMermaid = (code: string) => code.replace(/<((?:img|image)\s+)/gi, '&lt;$1')

/** 串行执行初始化和绘制，避免不同图表互相覆盖 Mermaid 的全局配置。 */
export const renderMermaid = (
  code: string,
  dark: boolean,
  isCancelled: () => boolean
): Promise<string | null> => {
  const result = renderQueue.then(async () => {
    if (isCancelled() || !code.trim()) {
      return null
    }

    const mermaid = await loadMermaid()
    if (isCancelled()) {
      return null
    }

    mermaid.initialize({
      theme: dark ? 'dark' : 'default',
      ...(/^\s*(mindmap|graph|flowchart)\b/i.test(code)
        ? { themeVariables: diagramTheme(dark) }
        : {}),
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
    })

    const { svg } = await mermaid.render(`standalone-mermaid-${nextId++}`, sanitizeMermaid(code))
    return isCancelled() ? null : svg
  })

  // 某张图失败不阻塞后续图表；调用方仍收到原始任务的错误。
  renderQueue = result.then(
    () => {},
    () => {}
  )
  return result
}
