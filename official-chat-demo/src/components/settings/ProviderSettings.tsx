import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  LONG_CONTEXT_PROVIDER_ID,
  OFFICIAL_PROVIDER_ID,
  SCHOOL_PROVIDER_ID,
  addProvider,
  createCustomProvider,
  fetchProviderModels,
  isProviderReady,
  removeProvider,
  resolveDelegate,
  setActiveProvider,
  updateProvider,
  useProviders,
  type Provider,
  type ProviderParams,
} from '../../services/providers.js'
import {
  canEnableVisionDelegate,
  isVisionDelegateOn,
  visionDelegateProvider,
} from '../../services/chat/imagePolicy.js'
import {
  canEnableDocumentDelegate,
  documentDelegateProvider,
  isDocumentDelegateOn,
} from '../../services/chat/documentPolicy.js'
import { isPdfPagesOn } from '../../services/chat/pdfPagesPolicy.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { Select } from '../base/Select.js'
import {
  IconEditOutline16,
  IconPlusOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import styles from './Settings.module.css'

/** 设置里的「服务商与模型」：选服务商、改地址与 Key、管模型与能力开关 */
export const ProviderSettings = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Provider | null>(null)
  const [fetching, setFetching] = useState(false)
  // 编辑态优先；否则跟随当前使用的服务商
  const selected = providers.find((item) => item.id === editingId) ?? providers.find((item) => item.id === activeId) ?? providers[0]
  // 补位服务商没填好时，能力入口会全部置灰，这里提前说明原因
  const delegate = selected ? resolveDelegate(selected, providers) : undefined
  // 「让 DeepSeek 官方代看一眼」是用户主动打开才生效的兜底（默认关）：
  // 补位服务商地址 + Key + 模型没配齐（或它自己也看不了图）时这个开关压根不让开
  const visionDelegate = selected ? visionDelegateProvider(selected, providers) : undefined
  const visionDelegateReady = selected ? canEnableVisionDelegate(selected, providers) : false
  // 「让 DeepSeek 官方代读文档」同样是用户主动打开才生效的兜底（默认关）：
  // 本机抽得出正文的文档永远用不到它，只有抽不出正文（扫描件、.doc 老格式）时才轮到它
  const documentDelegate = selected ? documentDelegateProvider(selected, providers) : undefined
  const documentDelegateReady = selected ? canEnableDocumentDelegate(selected, providers) : false
  const apiKey = useApiKeyForm(selected?.id ?? null, () => setEditingId(null))

  const fetchModels = async () => {
    if (!selected || fetching) {
      return
    }
    setFetching(true)
    try {
      const models = await fetchProviderModels(selected)
      showToast({
        key: models.length === 0 ? 'modelPickerFetchEmpty' : 'modelPickerFetched',
        ...(models.length === 0 ? { type: 'error' as const } : { params: { count: models.length } }),
      })
    } catch {
      showToast({ key: 'modelPickerFetchFailed', type: 'error' })
    } finally {
      setFetching(false)
    }
  }

  return (
    <>
      <div className={styles.providerRow}>
        <Select
          ariaLabel={t('modelPickerProvider')}
          className={styles.providerSelect}
          value={selected?.id ?? ''}
          options={providers.map((provider) => ({
            value: provider.id,
            label: `${provider.name}${provider.id === activeId ? ` · ${t('providerActive')}` : ''}`,
          }))}
          onChange={(id) => setEditingId(id)}
        />
        <Button
          variant="outlined"
          size="m"
          onClick={() => {
            const created = addProvider(createCustomProvider())
            setEditingId(created.id)
          }}
        >
          <IconPlusOutline16 />
          {t('providerAdd')}
        </Button>
        <IconButton
          tone="primary"
          icon={<IconTrashOutline16 />}
          tooltip={t('delete')}
          disabled={providers.length <= 1}
          onClick={() => selected && setPendingDelete(selected)}
        />
      </div>

      {selected ? (
        <>
          {selected.id !== activeId ? (
            <div className={styles.providerSwitch}>
              <Button variant="outlined" size="m" onClick={() => setActiveProvider(selected.id)}>
                {t('providerActive')}
              </Button>
            </div>
          ) : null}

          <Field
            label={t('providerName')}
            value={selected.name}
            onChange={(value) => updateProvider(selected.id, { name: value })}
          />

          <div className={styles.cell}>
            <div className={styles.label}>{t('providerProtocol')}</div>
            <Select
              ariaLabel={t('providerProtocol')}
              value={selected.protocol}
              options={[
                { value: 'anthropic', label: t('providerProtocolAnthropic') },
                { value: 'openai', label: t('providerProtocolOpenai') },
              ]}
              onChange={(protocol) => updateProvider(selected.id, { protocol })}
            />
            {/* 官方账号的两条路由能力不同，不写清楚没人会想到要换 */}
            {selected.id === OFFICIAL_PROVIDER_ID || selected.id === LONG_CONTEXT_PROVIDER_ID ? (
              <div className={styles.description}>
                {selected.protocol === 'anthropic'
                  ? t('providerProtocolAnthropicHint')
                  : t('providerProtocolOpenaiHint')}
              </div>
            ) : null}
          </div>

          <Field
            label={t('providerBaseUrl')}
            description={t('providerBaseUrlHint')}
            value={selected.baseUrl}
            mono
            onChange={(value) => updateProvider(selected.id, { baseUrl: value })}
          />

          <ApiKeyCell
            provider={selected}
            form={apiKey}
            onEditingChange={(editing) => setEditingId(editing ? selected.id : null)}
          />

          {/* 内置学校集群的模型名由校方命名（CSU 是带视觉的千问系模型），说明文案直接写在模型那一栏下面 */}
          <Field
            label={t('providerModels')}
            description={
              selected.id === SCHOOL_PROVIDER_ID
                ? t('providerModelsSchoolHint')
                : t('modelPickerAddModel')
            }
            value={selected.models.join(', ')}
            mono
            onChange={(value) =>
              updateProvider(selected.id, {
                models: value
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean),
              })
            }
          />

          <div className={styles.cell}>
            <div className={styles.label}>{t('modelPickerFetch')}</div>
            <Button
              variant="outlined"
              size="m"
              disabled={fetching}
              onClick={() => void fetchModels()}
            >
              <IconRefreshOutline16 />
              {fetching ? t('modelPickerFetching') : t('modelPickerFetch')}
            </Button>
          </div>

          <div className={styles.cell}>
            <div className={styles.label}>{t('providerDelegate')}</div>
            <div className={styles.description}>{t('providerDelegateHint')}</div>
            <Select
              ariaLabel={t('providerDelegate')}
              className={styles.providerSelect}
              value={selected.delegateId ?? ''}
              options={[
                { value: '', label: t('providerDelegateNone') },
                ...providers
                  .filter((provider) => provider.id !== selected.id)
                  .map((provider) => ({ value: provider.id, label: provider.name })),
              ]}
              onChange={(id) => updateProvider(selected.id, { delegateId: id || undefined })}
            />
            {delegate && !isProviderReady(delegate) ? (
              <div className={styles.providerWarn}>{t('providerDelegateIncomplete')}</div>
            ) : null}
            {delegate && delegate.protocol === 'openai' ? (
              <div className={styles.description}>{t('providerDelegateProtocolHint')}</div>
            ) : null}
          </div>

          <Capability
            label={t('providerSearch')}
            checked={selected.search}
            hint={selected.protocol === 'openai' ? t('providerDelegateSearchHint') : undefined}
            onChange={(checked) => updateProvider(selected.id, { search: checked })}
          />
          <Capability
            label={t('providerVision')}
            checked={selected.vision}
            hint={selected.vision ? t('providerVisionOnHint') : t('providerVisionOffHint')}
            onChange={(checked) => updateProvider(selected.id, { vision: checked })}
          />
          {/* 代看 = §27 那条「官方先转写」兜底的显式开关，**默认关闭**：
              关着时带图片的消息在发送前就报错停止，不会偷偷调官方、也不会偷偷计费 */}
          <Capability
            label={t('providerVisionDelegate')}
            checked={isVisionDelegateOn(selected)}
            hint={
              !visionDelegateReady
                ? t('providerVisionDelegateNeedsDelegate')
                : isVisionDelegateOn(selected)
                  ? t('providerVisionDelegateOnHint', { provider: visionDelegate?.name ?? '' })
                  : t('providerVisionDelegateHint')
            }
            disabled={!visionDelegateReady}
            onChange={(checked) => updateProvider(selected.id, { visionDelegate: checked })}
          />
          {/* 代读文档 = §28 第 2 条的显式花钱开关，**默认关闭**：
              文档默认在本机抽正文后交给当前服务商（零官方调用）；关着时「本机读不了的文档」
              在发送前就报错停止，不会偷偷调官方 Files、也不会偷偷计费 */}
          <Capability
            label={t('providerDocumentDelegate')}
            checked={isDocumentDelegateOn(selected)}
            hint={
              !documentDelegateReady
                ? t('providerDocumentDelegateNeedsDelegate')
                : isDocumentDelegateOn(selected)
                  ? t('providerDocumentDelegateOnHint', { provider: documentDelegate?.name ?? '' })
                  : t('providerDocumentDelegateHint')
            }
            disabled={!documentDelegateReady}
            onChange={(checked) => updateProvider(selected.id, { documentDelegate: checked })}
          />
          {/* PDF 整页转图（2026-11-29 用户拍板的主路），**默认打开**：
              PDF 不抽文字层，在本机逐页栅格化成 JPEG 直接发给能看图的服务商 ——
              这条路一分钱都不多花（没有官方调用，只是本机换一种喂法）；
              服务商看不了图时自动退回文字层，下面那行 hint 会把这件事说在前面。
              关掉它 = 回到 1.4.1 只读文字层的老做法（一条代码路径都不多走） */}
          <Capability
            label={t('providerPdfPages')}
            checked={isPdfPagesOn(selected)}
            hint={selected.vision ? t('providerPdfPagesHint') : t('providerPdfPagesNoVisionHint')}
            onChange={(checked) => updateProvider(selected.id, { pdfPages: checked })}
          />
          <Capability
            label={t('providerThinking')}
            checked={selected.thinking}
            hint={
              selected.thinkingOffUnsupported ? t('providerThinkingUnsupportedHint') : undefined
            }
            onChange={(checked) => updateProvider(selected.id, { thinking: checked })}
          />

          <NumberField
            label={t('providerTemperature')}
            value={selected.params.temperature}
            step={0.1}
            min={0}
            max={2}
            onChange={(value) =>
              updateProvider(selected.id, { params: withParam(selected.params, 'temperature', value) })
            }
          />
          <NumberField
            label={t('providerMaxTokens')}
            value={selected.params.maxTokens}
            step={1}
            min={1}
            onChange={(value) =>
              updateProvider(selected.id, { params: withParam(selected.params, 'maxTokens', value) })
            }
          />

          {!isProviderReady(selected) ? (
            <div className={styles.providerWarn}>{t('providerIncomplete')}</div>
          ) : null}
        </>
      ) : null}

      {pendingDelete ? (
        <Modal
          title={t('providerDeleteConfirmTitle')}
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <Button variant="outlined" autoFocus onClick={() => setPendingDelete(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  if (pendingDelete.id === editingId) {
                    setEditingId(null)
                  }
                  removeProvider(pendingDelete.id)
                  setPendingDelete(null)
                  showToast({ key: 'providerDeleted' })
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('providerDeleteConfirmDescription')}
        </Modal>
      ) : null}
    </>
  )
}

/** 数值参数：清空即从配置里移除该字段，交回服务端默认值 */
const withParam = (
  params: ProviderParams,
  key: keyof ProviderParams,
  value: number | undefined
): ProviderParams => {
  const next = { ...params }
  if (value === undefined) {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

const Field = ({
  label,
  description,
  value,
  mono,
  onChange,
}: {
  label: string
  description?: string
  value: string
  mono?: boolean
  onChange: (value: string) => void
}) => (
  <div className={styles.cell}>
    <div className={styles.label}>{label}</div>
    {description ? <div className={styles.description}>{description}</div> : null}
    <input
      className={clsx(styles.providerInput, mono && styles.providerInputMono)}
      value={value}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
    />
  </div>
)

const ApiKeyCell = ({
  provider,
  form,
  onEditingChange,
}: {
  provider: Provider
  form: ReturnType<typeof useApiKeyForm>
  onEditingChange: (editing: boolean) => void
}) => {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const setEditingState = (value: boolean) => {
    setEditing(value)
    onEditingChange(value)
  }
  return (
    <div className={styles.cell}>
      <div className={styles.label}>{t('providerApiKey')}</div>
      {provider.apiKey && !editing ? (
        <div className={styles.apiKeySaved}>
          <span className={styles.apiKeyMask}>{'*'.repeat(Math.min(provider.apiKey.length, 40))}</span>
          <IconButton
            tone="primary"
            icon={<IconEditOutline16 />}
            tooltip={t('apiKeyEdit')}
            onClick={() => setEditingState(true)}
          />
        </div>
      ) : (
        <div className={styles.apiKeyInput}>
          <input
            type="password"
            placeholder={t('apiKeyPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            value={form.value}
            onChange={(event) => form.setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void form.submit()
              }
            }}
          />
          <span className={styles.divider} />
          <button
            type="button"
            className={styles.confirm}
            disabled={form.verifying}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void form.submit()}
          >
            {form.verifying ? t('apiKeyVerifying') : t('confirm')}
          </button>
        </div>
      )}
      {editing && form.error ? (
        <div className={styles.errorRow}>
          <div className={styles.error}>{form.error}</div>
          {/* 自建网关常常没实现 GET /models，校验失败时也要能把 Key 存下来 */}
          <button type="button" className={styles.errorSaveAnyway} onClick={form.saveAnyway}>
            {t('apiKeySaveAnyway')}
          </button>
        </div>
      ) : null}
    </div>
  )
}

export const Capability = ({
  label,
  checked,
  hint,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  hint?: string
  disabled?: boolean
  onChange: (checked: boolean) => void
}) => (
  <div className={clsx(styles.cell, styles.row)}>
    <div className={styles.text}>
      <div className={styles.label}>{label}</div>
      {hint ? <div className={styles.description}>{hint}</div> : null}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={clsx(styles.switch, checked && styles.switchOn)}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.switchKnob} />
    </button>
  </div>
)

const NumberField = ({
  label,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string
  value: number | undefined
  step: number
  min: number
  max?: number
  onChange: (value: number | undefined) => void
}) => (
  <div className={styles.cell}>
    <div className={styles.label}>{label}</div>
    <input
      className={clsx(styles.providerInput, styles.providerInputMono)}
      type="number"
      inputMode="decimal"
      step={step}
      min={min}
      max={max}
      value={value ?? ''}
      onChange={(event) => {
        const raw = event.target.value.trim()
        if (!raw) {
          onChange(undefined)
          return
        }
        const parsed = Number.parseFloat(raw)
        if (Number.isFinite(parsed)) {
          onChange(parsed)
        }
      }}
    />
  </div>
)
