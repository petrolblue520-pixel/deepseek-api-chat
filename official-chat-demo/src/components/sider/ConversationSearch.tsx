import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { selectSession } from '../../services/chat/store.js'
import type { SearchHit } from '../../services/chat/search.js'
import { IconCloseOutline16, IconSearchOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { requestMessageJump } from '../messages/messageJump.js'
import {
  closeConversationSearch,
  setConversationSearchQuery,
  useConversationSearch,
} from './conversationSearchState.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './ConversationSearch.module.css'

/** 结果行的稳定标识：同一会话的标题命中与消息命中不会撞 */
const hitKey = (hit: SearchHit) => `${hit.sessionId}:${hit.messageId ?? 'title'}`

/** 命中来源标签：标题命中单独标出来，用户能分清命中的是会话名还是消息正文 */
const roleKey = (hit: SearchHit) =>
  hit.role === 'title'
    ? ('sessionSearchInTitle' as const)
    : hit.role === 'user'
      ? ('sessionSearchRoleUser' as const)
      : ('sessionSearchRoleAssistant' as const)

/**
 * 侧栏的「搜索全部对话」面板：输入框 + 进度 + 流式结果。
 * 结果由 conversationSearchState 边扫边追加，这里只负责渲染与键盘操作。
 */
export const ConversationSearch = () => {
  const t = useTranslate()
  const query = useConversationSearch((state) => state.query)
  const results = useConversationSearch((state) => state.results)
  const running = useConversationSearch((state) => state.running)
  const scanned = useConversationSearch((state) => state.scanned)
  const total = useConversationSearch((state) => state.total)
  const truncated = useConversationSearch((state) => state.truncated)
  const elapsedMs = useConversationSearch((state) => state.elapsedMs)
  const listRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)

  // 换关键词后高亮回到第一条
  useEffect(() => {
    setActive(0)
  }, [query])

  // 键盘上下移动时把当前项滚进可视区（鼠标悬停也会改 active，同样是这个效果）
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [active, results])

  const openHit = (hit: SearchHit) => {
    selectSession(hit.sessionId)
    if (hit.messageId) {
      requestMessageJump(hit.sessionId, hit.messageId)
    }
    // 移动端抽屉挡住正文，选中后收起；桌面端面板留着，方便接着看下一条
    closeMobileSider()
  }

  const status = (() => {
    if (!query.trim()) {
      return t('sessionSearchHint')
    }
    if (running) {
      return t('sessionSearchProgress', { scanned, total, count: results.length })
    }
    // 防抖期间还没开始扫，不能说「没有找到」——那是搜完之后才成立的结论
    if (elapsedMs === null) {
      return t('sessionSearchStarting')
    }
    if (results.length === 0) {
      return t('sessionSearchEmpty')
    }
    return t('sessionSearchDone', { count: results.length, ms: elapsedMs })
  })()

  return (
    <div className={styles.search}>
      <div className={styles.head}>
        <span className={styles.headTitle}>{t('sessionSearchButton')}</span>
        <IconButton
          icon={<IconCloseOutline16 />}
          tooltip={t('close')}
          onClick={closeConversationSearch}
        />
      </div>
      <div className={styles.bar}>
        <span className={styles.barIcon}>
          <IconSearchOutline16 />
        </span>
        <input
          className={styles.input}
          value={query}
          autoFocus
          placeholder={t('sessionSearchPlaceholder')}
          aria-label={t('sessionSearchPlaceholder')}
          onChange={(event) => setConversationSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              // 有词先清词，空的时候再按一次才关面板
              if (query) {
                setConversationSearchQuery('')
              } else {
                closeConversationSearch()
              }
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (results.length === 0) {
                return
              }
              event.preventDefault()
              setActive((index) => {
                const next = event.key === 'ArrowDown' ? index + 1 : index - 1
                return Math.min(Math.max(next, 0), results.length - 1)
              })
              return
            }
            if (event.key === 'Enter') {
              const hit = results[active] ?? results[0]
              if (hit) {
                event.preventDefault()
                openHit(hit)
              }
            }
          }}
        />
        {query ? (
          <IconButton
            icon={<IconCloseOutline16 />}
            tooltip={t('sessionSearchClear')}
            onClick={() => setConversationSearchQuery('')}
          />
        ) : null}
      </div>
      <div className={styles.status} data-running={running} role="status" aria-live="polite">
        <span>{status}</span>
        {truncated ? <span>{t('sessionSearchTruncated', { count: results.length })}</span> : null}
      </div>
      <div ref={listRef} className={styles.results}>
        {results.map((hit, index) => (
          <button
            key={hitKey(hit)}
            type="button"
            data-active={index === active}
            className={clsx(styles.hit, index === active && styles.hitActive)}
            onClick={() => openHit(hit)}
            onMouseEnter={() => setActive(index)}
          >
            <div className={styles.hitTop}>
              <span className={styles.hitTitle}>{hit.sessionTitle || t('untitledChat')}</span>
              <span className={styles.hitRole}>{t(roleKey(hit))}</span>
            </div>
            {hit.snippets.map((snippet, snippetIndex) => (
              <div key={`${hitKey(hit)}-${snippetIndex}`} className={styles.hitSnippet}>
                {snippet.map((part, partIndex) =>
                  part.hit ? (
                    <mark key={partIndex} className={styles.mark}>
                      {part.text}
                    </mark>
                  ) : (
                    <span key={partIndex}>{part.text}</span>
                  )
                )}
              </div>
            ))}
          </button>
        ))}
      </div>
    </div>
  )
}
