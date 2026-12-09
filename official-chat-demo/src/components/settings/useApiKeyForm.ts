import { useState } from 'react'
import { ApiError, verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { mergeModels, updateProvider, useProviders } from '../../services/providers.js'
import { useTranslate } from '../../i18n/index.js'

/**
 * 输入 API Key 后先用 GET /models 校验，通过才保存，并把拉到的模型并进服务商配置。
 * 校验不通过时 Key 也可以先存下来（部分自建网关没实现 /models）。
 */
export const useApiKeyForm = (providerId: string | null, onSaved?: () => void) => {
  const t = useTranslate()
  const provider = useProviders((state) =>
    state.providers.find((item) => item.id === providerId)
  )
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null)
  const cause = failure?.cause
  const error =
    failure === null
      ? null
      : classifyApiError(cause) === 'unauthorized'
        ? t('apiKeyInvalid')
        : classifyApiError(cause) === 'network'
          ? t('commonNetworkErrorToast')
          : t('apiKeyVerificationFailed', {
              message:
                cause instanceof ApiError && cause.localMessage
                  ? t(cause.localMessage.key, cause.localMessage.params)
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })

  const submit = async () => {
    const apiKey = value.trim()
    if (!apiKey || verifying || !provider) {
      return
    }
    setVerifying(true)
    setFailure(null)
    try {
      const models = await verifyApiKey({ ...provider, apiKey })
      updateProvider(provider.id, { apiKey })
      if (models.length > 0) {
        mergeModels(provider.id, models)
      }
      setValue('')
      onSaved?.()
    } catch (e) {
      setFailure({ cause: e })
    } finally {
      setVerifying(false)
    }
  }

  /**
   * 校验失败时也能先把 Key 存下来：自建网关（学校集群等）常常没实现 `GET /models`，
   * 只要聊天接口可用就应该让人用得下去。
   */
  const saveAnyway = () => {
    const apiKey = value.trim()
    if (!apiKey || !provider) {
      return
    }
    updateProvider(provider.id, { apiKey })
    setValue('')
    setFailure(null)
    onSaved?.()
  }

  return { value, setValue, verifying, error, submit, saveAnyway }
}
