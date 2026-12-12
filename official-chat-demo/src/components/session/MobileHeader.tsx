import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { ModelPickerTrigger } from '../modelPicker/ModelPicker.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏；会话页再显示标题、模型选择与开启新对话 */
export const MobileHeader = ({
  title,
  modelPicker,
}: {
  title?: string
  /** 新对话页没有标题，但同样要能先选好服务商和模型 */
  modelPicker?: boolean
}) => {
  const t = useTranslate()
  return (
    <div className={styles.header}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        data-menu-target=""
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
      {title === undefined ? null : <div className={styles.title}>{title}</div>}
      {title === undefined && !modelPicker ? null : (
        <div className={styles.actions}>
          <ModelPickerTrigger />
          {title === undefined ? null : (
            <IconButton
              size="xl"
              tone="primary"
              icon={<IconNewChatOutline20 />}
              aria-label={t('newChat')}
              onClick={newChat}
            />
          )}
        </div>
      )}
    </div>
  )
}
