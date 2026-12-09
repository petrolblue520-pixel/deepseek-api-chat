/**
 * 拓展面板专用的图标：加号、叉号、拍照、相册、文件。
 * 单独放在这里，不动 base/icons.tsx（那边有别的改动在进行）。
 */

/** 加号（未展开时的入口） */
export const IconPanelPlus16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="7.25" y="2" width="1.5" height="12" rx="0.75" fill="currentColor" />
    <rect x="2" y="7.25" width="12" height="1.5" rx="0.75" fill="currentColor" />
  </svg>
)

/** 叉号（展开后退出拓展界面） */
export const IconPanelClose16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="7.25" y="1.75" width="1.5" height="12.5" rx="0.75" fill="currentColor" transform="rotate(45 8 8)" />
    <rect x="7.25" y="1.75" width="1.5" height="12.5" rx="0.75" fill="currentColor" transform="rotate(-45 8 8)" />
  </svg>
)

/** 拍照 */
export const IconPanelCamera20 = () => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect
      x="2.5"
      y="6"
      width="15"
      height="10.5"
      rx="2.6"
      stroke="currentColor"
      strokeWidth="1.4"
    />
    <path
      d="M7.3 6 8.3 3.95A1.2 1.2 0 0 1 9.4 3.25h1.2a1.2 1.2 0 0 1 1.1.7L12.7 6"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="10" cy="11.2" r="2.9" stroke="currentColor" strokeWidth="1.4" />
  </svg>
)

/** 相册 */
export const IconPanelAlbum20 = () => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect
      x="2.5"
      y="4"
      width="15"
      height="12"
      rx="2.6"
      stroke="currentColor"
      strokeWidth="1.4"
    />
    <circle cx="7.2" cy="8.4" r="1.35" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M3.4 14.6 7.5 10.9a1.4 1.4 0 0 1 1.9 0l3.4 3.2"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="m12.2 12.7 1-1a1.4 1.4 0 0 1 1.9 0l1.4 1.4"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/** 文件 */
export const IconPanelFile20 = () => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M11.2 2.8H6.4A2.4 2.4 0 0 0 4 5.2v9.6a2.4 2.4 0 0 0 2.4 2.4h7.2a2.4 2.4 0 0 0 2.4-2.4V7.6l-4.8-4.8Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path
      d="M11.2 3v3.1a1.5 1.5 0 0 0 1.5 1.5h3.2"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)
