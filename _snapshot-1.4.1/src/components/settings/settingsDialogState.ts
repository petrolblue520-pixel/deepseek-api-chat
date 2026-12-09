import { create } from 'zustand'
import { getActiveProvider, isProviderReady, useProviders } from '../../services/providers.js'

/** 设置弹窗的分组：通用设置 / 费用统计 / 服务商与模型 / 数据管理 */
export type SettingsSection = 'general' | 'cost' | 'provider' | 'data'

/** 设置弹窗：侧边栏底部、没有可用服务商时的操作与 401 提示都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, section })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 当前服务商是否填好了地址和 Key */
export const useActiveProviderReady = () => {
  useProviders((state) => state.providers)
  useProviders((state) => state.activeId)
  return isProviderReady(getActiveProvider())
}

/** 没有可用的服务商时打开设置并选中「服务商与模型」，返回是否已经配置好 */
export const ensureApiKey = () => {
  if (isProviderReady(getActiveProvider())) {
    return true
  }
  openSettings('provider')
  return false
}
