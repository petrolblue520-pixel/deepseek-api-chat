import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { isVisionDelegateOn } from '../../services/chat/imagePolicy.js'
import {
  fetchProviderModels,
  isProviderReady,
  resolveDelegate,
  selectModel,
  setActiveProvider,
  supportsCapability,
  updateProvider,
  useProviders,
  type Provider,
} from '../../services/providers.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { IconCheckOutline16, IconPlusOutline16, IconRefreshOutline16 } from '../base/icons.js'
import styles from './ModelPicker.module.css'

/** 顶栏上的「服务商 · 模型」芯片，点开模型选择窗口 */
export const ModelPickerTrigger = ({ className }: { className?: string }) => {
  const [open, setOpen] = useState(false)
  const provider = useProviders((state) =>
    state.providers.find((item) => item.id === state.activeId)
  )
  const label = provider ? `${provider.name} · ${provider.model || '—'}` : '—'
  return (
    <>
      <button
        type="button"
        className={clsx(styles.chip, className)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className={styles.chipDot} data-ok={!!provider?.apiKey} />
        <span className={styles.chipLabel}>{label}</span>
      </button>
      {open ? <ModelPickerDialog onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/**
 * 模型选择窗口：左侧服务商、右侧模型。
 * 移动端把两栏折成"先服务商后模型"的单列，避免横向挤压。
 */
const ModelPickerDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const [pickedProviderId, setPickedProviderId] = useState(activeId)
  const [draftModel, setDraftModel] = useState('')
  const [fetching, setFetching] = useState(false)
  const picked = providers.find((item) => item.id === pickedProviderId) ?? providers[0]
  // 这个服务商缺的能力有没有人补位（如把图片、联网搜索交给 DeepSeek 官方）；补位服务商没配好时不算
  const delegate = picked ? resolveDelegate(picked, providers) : undefined
  const readyDelegate = delegate && isProviderReady(delegate) ? delegate : undefined

  const useProvider = (provider: Provider) => {
    setActiveProvider(provider.id)
    // 选服务商的同时把它设为当前使用，避免"看了一个、用的是另一个"
    setPickedProviderId(provider.id)
  }

  const chooseModel = (model: string) => {
    if (!picked) {
      return
    }
    setActiveProvider(picked.id)
    selectModel(picked.id, model)
    showToast({ key: 'modelPickerCurrent' })
    onClose()
  }

  const fetchModels = async () => {
    if (!picked || fetching) {
      return
    }
    setFetching(true)
    try {
      const models = await fetchProviderModels(picked)
      if (models.length === 0) {
        showToast({ key: 'modelPickerFetchEmpty', type: 'error' })
      } else {
        showToast({ key: 'modelPickerFetched', params: { count: models.length } })
      }
    } catch {
      showToast({ key: 'modelPickerFetchFailed', type: 'error' })
    } finally {
      setFetching(false)
    }
  }

  const addModel = () => {
    const model = draftModel.trim()
    if (!picked || !model) {
      return
    }
    updateProvider(picked.id, { models: [...picked.models, model] })
    setDraftModel('')
  }

  return (
    <Modal
      title={t('modelPickerTitle')}
      closable
      className={styles.dialog}
      mainClassName={styles.dialogMain}
      onClose={onClose}
      footer={
        <div className={styles.footer}>
          <Button
            variant="outlined"
            size="m"
            disabled={!picked || fetching}
            onClick={() => void fetchModels()}
          >
            <IconRefreshOutline16 />
            {fetching ? t('modelPickerFetching') : t('modelPickerFetch')}
          </Button>
          <div className={styles.addModel}>
            <input
              className={styles.addInput}
              value={draftModel}
              placeholder={t('modelPickerAddModel')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setDraftModel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  addModel()
                }
              }}
            />
            <Button variant="outlined" size="m" disabled={!draftModel.trim()} onClick={addModel}>
              <IconPlusOutline16 />
              {t('modelPickerAdd')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.providerColumn}>
        <div className={styles.columnTitle}>{t('modelPickerProvider')}</div>
        <div className={styles.providerList} role="listbox">
          {providers.map((provider) => (
            <button
              key={provider.id}
              type="button"
              role="option"
              aria-selected={provider.id === picked?.id}
              className={clsx(
                styles.providerItem,
                provider.id === picked?.id && styles.providerItemActive
              )}
              onClick={() => useProvider(provider)}
            >
              <span className={styles.providerName}>
                {provider.name}
                {provider.id === activeId ? (
                  <span className={styles.badge}>{t('providerActive')}</span>
                ) : null}
              </span>
              <span className={styles.providerMeta}>
                {provider.apiKey ? provider.model || '—' : t('providerNotConfigured')}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className={styles.modelColumn}>
        <div className={styles.columnTitle}>
          {t('modelPickerModel')}
          {picked ? <span className={styles.columnHint}>{picked.name}</span> : null}
        </div>
        {picked && picked.models.length > 0 ? (
          <div className={styles.modelList} role="listbox">
            {picked.models.map((model) => {
              const current = picked.id === activeId && picked.model === model
              return (
                <button
                  key={model}
                  type="button"
                  role="option"
                  aria-selected={current}
                  className={clsx(styles.modelItem, current && styles.modelItemActive)}
                  onClick={() => chooseModel(model)}
                >
                  <span className={styles.modelName}>{model}</span>
                  {current ? <IconCheckOutline16 /> : null}
                </button>
              )
            })}
          </div>
        ) : (
          <div className={styles.empty}>{t('modelPickerNoModels')}</div>
        )}
        {picked && readyDelegate ? (
          <div className={styles.note}>
            {t('modelPickerDelegateNote', { provider: readyDelegate.name })}
            {/* 只有本服务商看不懂图**且用户主动打开了代看**才会由补位服务商转写；
                自己能看图、或者代看关着（默认，会发送前报错）时都不能再说「图片由它转写」 */}
            {!supportsCapability(picked, 'vision') && isVisionDelegateOn(picked)
              ? ` · ${t('modelPickerDelegateVisionNote', { provider: readyDelegate.name })}`
              : null}
          </div>
        ) : picked && !supportsCapability(picked, 'search') ? (
          <div className={styles.note}>{t('searchUnsupportedHint')}</div>
        ) : null}
      </div>
    </Modal>
  )
}
