import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus, isContextOverflowError } from '../api/errors.js'
import { LONG_CONTEXT_PROVIDER_ID, getActiveProvider } from '../providers.js'
import type { AssistantMessage } from './types.js'

export type Notice = {
  text: string
  /** 模板答复使用正文样式；其余统一为红色错误提示。 */
  presentation?: 'response'
  /** 需要用户处理的问题附带的操作 */
  action?: 'apiKey' | 'topUp' | 'longContext'
}

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    const { kind, status, localMessage } = reply.error
    // 导入的历史可能来自不同版本；不识别的文案沿用保存时的原文。
    const message =
      localMessage && isTranslationKey(localMessage.key)
        ? translate(localMessage.key, localMessage.params)
        : reply.error.message
    // 历史补传错误刷新后仍需说明原因，恢复沿用附件卡片或重新生成。
    if (kind === 'upload') {
      return { text: message || translate('uploadFileStatusFailed') }
    }
    if (kind === 'network') {
      return { text: translate('commonNetworkErrorToast') }
    }
    switch (classifyStatus(status)) {
      case 'unauthorized':
        return { text: translate('replyInvalidApiKey'), action: 'apiKey' }
      case 'insufficientBalance':
        return { text: translate('replyInsufficientBalance'), action: 'topUp' }
      case 'rateLimited':
        return { text: translate('replyRateLimited') }
      case 'serverBusy':
        return { text: translate('completionServerBusyToast') }
      default: {
        // 上下文超限：官方协议那条路由的单轮输入上限低，给一个「切到长文本重试」的按钮。
        // 看的是**实际回答这一轮的服务商**（补位时是 servedBy），以及用户当前选中的是谁 ——
        // 已经在长文本路由上还说「切到长文本」就没意义，改成拆轮次的提示。
        if (!localMessage && isContextOverflowError(status, reply.error.message)) {
          const servedId = reply.servedBy ?? reply.providerId
          const alreadyLong =
            servedId === LONG_CONTEXT_PROVIDER_ID || getActiveProvider().id === LONG_CONTEXT_PROVIDER_ID
          if (alreadyLong) {
            return { text: translate('replyContextOverflowSame') }
          }
          return { text: translate('replyContextOverflow'), action: 'longContext' }
        }
        return message ? { text: message } : null
      }
    }
  }
  const template = getTemplateText(reply)
  // 归档不带结构化错误，错误文案保存在模板中，仍按错误提示展示。
  if (reply.status === 'error' && template) {
    return { text: template }
  }
  if (reply.stopReason === 'refusal') {
    // 导入的拒绝回复优先展示归档中的模板，普通正文仍不可展示。
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
