import { useDrawerLayout, useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

/** 新对话：问候语 + 输入框。桌面端居中；移动端输入框吸底 */
export const Welcome = () => {
  const t = useTranslate()
  // isMobile：版式（窄屏才把「内容由 AI 生成」放在输入框下面）；drawerLayout：顶栏三条杠跟着侧栏形态走
  const isMobile = useIsMobile()
  const drawerLayout = useDrawerLayout()
  return (
    <div className={styles.container}>
      {drawerLayout ? <MobileHeader modelPicker /> : null}
      <div className={styles.welcome}>
        <div className={styles.greeting}>{t('welcomeMessageChat250808')}</div>
        <ChatInput sessionId={null} />
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}