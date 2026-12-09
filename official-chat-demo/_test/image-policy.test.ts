/**
 * 「图片能力以设置里该服务商的开关为唯一依据，不支持就报错停止」的离线断言（2026-11-28 口径）。
 *
 * 用户原话：上传图片时先查设置里当前这个 API 是否支持；支持才发图；
 * **不支持就返回报错停止思考** —— 不要「看起来能用、其实偷偷调了官方并计费」。
 *
 * 五段：
 * 1. 判定纯函数的真值表：{vision} × {代看} × {补位齐不齐} × {有没有已存转写} = 16 种组合逐条钉住；
 * 2. 接到真实服务商配置上：内置学校默认 inline、关掉图片输入 + 代看关 = block、
 *    选图阶段不上传官方（imageHandlingProvider 为空）、老会话的已存转写照样复用；
 * 3. **发送前拦截**：跑真实的 sendMessage，拦住时 fetch 一次都没被调用、
 *    会话没被创建、草稿的文字与附件一条都不丢（证明不是 fetch 失败后补救）；
 *    同时反向钉住**图片策略只管带图片的消息** —— 关掉「图片输入」的服务商照旧能发纯文字
 *    （_shots/mobile-enter-check.mjs 真浏览器抓到过这个回归，别再犯）；
 * 4. 配置 schema 4 → 5 迁移：不覆盖用户值、幂等、版本 ≥5 不写盘、2 → 3 → 4 → 5 链路不断；
 * 5. 费用口径没回退：学校轮次仍不计价，只有真调官方那次才计价。
 */
import {
  LONG_CONTEXT_PROVIDER_ID,
  OFFICIAL_PROVIDER_ID,
  PROVIDERS_SCHEMA_VERSION,
  SCHOOL_PROVIDER_ID,
  createCustomProvider,
  createLongContextProvider,
  createOfficialProvider,
  createSchoolProvider,
  useProviders,
  migrateProviders,
  readProvidersSchemaVersion,
  upgradeProviderConfigs,
  upgradeVisionDelegate,
  type Provider,
} from '../src/services/providers.js'
import {
  canEnableVisionDelegate,
  imageBlockMessage,
  imageHandlingProvider,
  isVisionDelegateOn,
  planDraftImages,
  planImage,
  planRoundImages,
  visionDelegateProvider,
} from '../src/services/chat/imagePolicy.js'
import { draftImageBlock, sendMessage, useChatStore } from '../src/services/chat/store.js'
import { setDraftText, useDrafts } from '../src/services/chat/drafts.js'
import { estimateCost, isOfficialBaseUrl } from '../src/services/pricing.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}
const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(actual === expected, message + '（实测 ' + JSON.stringify(actual) + '）')

const bools = [true, false]


/**
 * 注意：这里导出的是**函数**不是立即执行的 IIFE。
 * 本文件要改 useProviders / useDrafts 的全局状态，必须等前面所有离线模块跑完再开始
 * （跑完在 finally 里原样还回去），否则会把服务商列表漏给同期运行的其它模块。
 */
export const imagePolicyChecks = async (): Promise<void> => {
  // ---------- 1. 真值表：16 种组合 ----------
  console.log('\n[image-policy 1] 判定纯函数的真值表（2 × 2 × 2 × 2 = 16 种组合）')
  const rows: string[] = []
  for (const vision of bools) {
    for (const visionDelegate of bools) {
      for (const delegateReady of bools) {
        for (const hasStoredDigest of bools) {
          const input = { vision, visionDelegate, delegateReady, hasStoredDigest }
          const plan = planImage(input)
          // 期望按口径重算一遍（与实现无关的第三条表达），三者必须一致
          const expected = vision
            ? 'inline'
            : hasStoredDigest
              ? 'officialDigest:stored'
              : !visionDelegate
                ? 'block:providerVisionOff'
                : !delegateReady
                  ? 'block:visionDelegateIncomplete'
                  : 'officialDigest:delegate'
          const actual = plan.mode === 'officialDigest' ? 'officialDigest:' + plan.source : plan.mode === 'block' ? 'block:' + plan.reason : plan.mode
          const label =
            'vision=' + (vision ? 'on' : 'off') +
            ' 代看=' + (visionDelegate ? 'on' : 'off') +
            ' 补位=' + (delegateReady ? '齐' : '不齐') +
            ' 已存转写=' + (hasStoredDigest ? '有' : '无') +
            ' → ' + expected
          eq(actual, expected, label)
          rows.push(label)
          // 拦住时永远给得出可操作文案（界面要能点名服务商）
          if (plan.mode === 'block') {
            eq(
              imageBlockMessage(plan, { name: '学校集群' } as unknown as Provider).params?.provider,
              '学校集群',
              label + ' 有可操作文案'
            )
          }
        }
      }
    }
  }
  eq(rows.length, 16, '真值表覆盖 16 种组合')
  eq(rows.filter((row) => row.includes('block')).length, 3, '其中 3 种组合会被拦住（关掉图片输入又没开代看的三种配置）')
  eq(rows.filter((row) => row.includes('officialDigest:stored')).length, 4, '有已存转写的 4 种组合一律复用（不看代看开关）')
  eq(rows.filter((row) => row.includes('→ inline')).length, 8, '服务商自己能看图的 8 种组合一律内联直发')

  // ---------- 2. 接到真实服务商配置上 ----------
  console.log('\n[image-policy 2] 真实配置下的判定与上传目标')
  const official = { ...createOfficialProvider('sk-official'), model: 'deepseek-flash' }
  const long = createLongContextProvider(official.apiKey)
  const school = { ...createSchoolProvider(), apiKey: 'sk-school', baseUrl: 'https://csu-gateway.example.edu/v1' }
  const providers = [official, long, school]
  eq(school.vision, true, '内置学校集群默认打开「图片输入」（§27 的成果）')
  eq(isVisionDelegateOn(school), false, '「代看一眼」默认关闭')
  eq(PROVIDERS_SCHEMA_VERSION, 6, '当前配置结构版本为 6（第六版补显式 documentDelegate=false，见 document-extract）')

  // 幕三口径：vision on → inline，且图片由「学校自己」处理，不会偷偷上传官方
  const inlinePlan = planRoundImages(school, { hasImages: true, hasStoredDigest: false }, providers)
  eq(inlinePlan.mode, 'inline', '学校默认（vision on）带新图 → inline')
  eq(imageHandlingProvider(school, providers)?.id, SCHOOL_PROVIDER_ID, '图片交给学校自己，不会去传官方 Files')

  // 幕一口径：vision off + 代看关（新默认）→ block，并且选图阶段不上传任何附件
  const schoolOff = { ...school, vision: false }
  const blocked = planRoundImages(schoolOff, { hasImages: true, hasStoredDigest: false }, providers)
  eq(blocked.mode, 'block', 'vision off + 代看关 → block')
  eq(blocked.mode === 'block' ? blocked.reason : null, 'providerVisionOff', '拦住原因是「没开图片输入」')
  eq(imageHandlingProvider(schoolOff, providers), undefined, '拦住时选图阶段不建上传任务（一个字节都不发）')
  eq(canEnableVisionDelegate(schoolOff, providers), true, '补位配齐时代看开关允许打开')
  // 幕二口径：显式打开代看 → 才允许花官方的钱
  const schoolDelegating = { ...schoolOff, visionDelegate: true }
  const digestPlan = planRoundImages(schoolDelegating, { hasImages: true, hasStoredDigest: false }, providers)
  eq(digestPlan.mode, 'officialDigest', '代看打开 + 补位配齐 → 才允许官方转写')
  eq(digestPlan.mode === 'officialDigest' ? digestPlan.source : null, 'delegate', '这次要真调官方（会计费）')
  eq(imageHandlingProvider(schoolDelegating, providers)?.id, OFFICIAL_PROVIDER_ID, '代看打开后图片才提前上传给官方')
  // 补位没配齐：开关不该允许打开，硬开着也照样拦住
  const officialBlinded = providers.map((item) => (item.id === OFFICIAL_PROVIDER_ID ? { ...item, apiKey: '' } : item))
  eq(canEnableVisionDelegate(schoolOff, officialBlinded), false, '官方没填 Key 时代看开关不允许打开')
  const halfConfigured = planRoundImages(schoolDelegating, { hasImages: true, hasStoredDigest: false }, officialBlinded)
  eq(halfConfigured.mode, 'block', '硬开着代看但补位没配齐 → 仍然 block')
  eq(halfConfigured.mode === 'block' ? halfConfigured.reason : null, 'visionDelegateIncomplete', '拦住原因是「补位服务商没配齐」')
  eq(visionDelegateProvider(schoolOff, officialBlinded), undefined, '补位不齐时拿不到代看服务商')
  // 老会话：已存转写照常复用（不看代看开关，也不花钱）
  const reused = planRoundImages(schoolOff, { hasImages: true, hasStoredDigest: true }, providers)
  eq(reused.mode, 'officialDigest', '已存转写 → 继续复用，不因为新策略把老会话堵住')
  eq(reused.mode === 'officialDigest' ? reused.source : null, 'stored', '复用已存转写 = 零官方调用')
  // 整轮补位给官方时（文档 / 搜索）：判定对象是官方，官方能看图 → inline
  const withDoc = planDraftImages([{ isImage: true }, { isImage: false }], school, providers)
  eq(withDoc.serving.id, OFFICIAL_PROVIDER_ID, '带文档时整轮交给官方，判定看官方')
  eq(withDoc.plan.mode, 'inline', '官方能看图 → 这一轮图片内联直发官方')
  eq(planDraftImages([{ isImage: false }], schoolOff, providers).plan.mode, 'inline', '纯文档草稿不涉及图片能力，不拦')

  // ---------- 3. 发送前拦截：一条请求都不发、草稿不丢 ----------
  console.log('\n[image-policy 3] sendMessage 的第一道闸（发送前拦截，不是 fetch 失败后补救）')
  const previousProviders = useProviders.getState()
  const previousDrafts = useDrafts.getState()
  const previousChat = { ...useChatStore.getState() }
  const originalFetch = globalThis.fetch
  const calls: { url: string; body: string }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), body: typeof init.body === 'string' ? init.body : '' })
    return new Response('nope', { status: 599 })
  }) as unknown as typeof fetch
  try {
    useProviders.setState({ providers: [official, long, schoolOff], activeId: SCHOOL_PROVIDER_ID })
    useDrafts.setState({
      drafts: new Map([
        [
          null,
          {
            text: '这张图里是什么？',
            attachments: [
              {
                id: 'f1',
                file: { name: 'photo.png', size: 3, type: 'image/png' } as unknown as File,
                isImage: true,
                previewUrl: null,
              },
            ],
          },
        ],
      ]),
    })
    useChatStore.setState({ ready: true, sessions: [], sessionCache: {}, activeId: null, streaming: {} })
    const notice = draftImageBlock(null)
    eq(notice?.key, 'imageSendBlockedVision', '输入框拿到的提示点名「没开图片输入」这条')
    eq(notice?.params?.provider, schoolOff.name, '提示里点名当前服务商名字')
    const sent = sendMessage(null)
    eq(sent, false, 'sendMessage 被拦住，返回 false')
    eq(calls.length, 0, '拦住后 fetch 调用数 = 0（学校没发、官方也没发，连上传都没发）')
    eq(useChatStore.getState().sessions.length, 0, '连会话都没被创建（不是发完再报错）')
    eq(Object.keys(useChatStore.getState().streaming).length, 0, '没有进入流式（无「正在生成 / 正在识别图片」）')
    eq(getDraftText(null), '这张图里是什么？', '用户已输入的文字没丢')
    eq(getDraftAttachmentCount(null), 1, '已选附件没丢（可以去开开关后直接再发）')
    // 打开代看 → 闸门放行（真正发请求由 §2 与真浏览器 E2E 覆盖，这里不碰 IndexedDB）
    useProviders.setState({
      providers: [official, long, { ...schoolOff, visionDelegate: true }],
      activeId: SCHOOL_PROVIDER_ID,
    })
    eq(draftImageBlock(null), null, '打开「代看一眼」+ 补位配齐 → 闸门放行（允许花钱那条路没删）')
    useProviders.setState({ providers: [official, long, school], activeId: SCHOOL_PROVIDER_ID })
    eq(draftImageBlock(null), null, '学校默认（图片输入打开）→ 闸门放行')
    useProviders.setState({ providers: [official, long, schoolOff], activeId: SCHOOL_PROVIDER_ID })
    eq(calls.length, 0, '以上判定过程一个请求都没发')
    // 反向：图片策略只管带图片的消息 —— 纯文字轮次必须照常发出去
    useDrafts.setState({ drafts: new Map([[null, { text: '纯文字一句', attachments: [] }]]) })
    eq(draftImageBlock(null), null, '没有图片的草稿 → 闸门放行（图片策略只管带图片的消息）')
    eq(
      planRoundImages(schoolOff, { hasImages: false, hasStoredDigest: false }, [official, long, schoolOff]).mode,
      'inline',
      '本轮没带图片 → 根本不做图片判定（关掉图片输入的服务商照样能发纯文字）'
    )
    // 真实「把纯文字发出去」这一步要 rAF 与 IndexedDB，Node 里没有，所以由真浏览器检查钉住：
    // _shots/mobile-enter-check.mjs（手机端点发送）与 _shots/freeze-window-check.mjs（巨大会话里发消息）
    // 用的都是 vision=false 的服务商 —— 这两条被图片策略误拦过一次，别再犯；
    // _shots/vision-policy-e2e.mjs 幕一则在同一页里先发纯文字（1 个请求）再发图片（0 个新增请求）。
    eq(calls.length, 0, '以上纯判定过程仍然一个请求都没发')
    // 老会话的复用判定不受新策略影响
    eq(planRoundImages(schoolOff, { hasImages: true, hasStoredDigest: true }, [official, long, schoolOff]).mode, 'officialDigest', '老会话有转写 → 判定为复用，不拦')
    setDraftText(null, '换一段文字')
    eq(getDraftText(null), '换一段文字', '草稿仍可继续编辑')
  } finally {
    globalThis.fetch = originalFetch
    useDrafts.setState(previousDrafts)
    useProviders.setState(previousProviders)
    useChatStore.setState(previousChat)
  }

  // ---------- 4. 配置 schema 4 → 5 迁移 ----------
  console.log('\n[image-policy 4] 配置结构 4 → 5 迁移（当前版 6，同一条链一起跑）')
  eq(createOfficialProvider().visionDelegate, false, '新建官方服务商显式带着「代看 = 关」')
  eq(createSchoolProvider().visionDelegate, false, '新建学校集群显式带着「代看 = 关」')
  eq(createCustomProvider().visionDelegate, false, '新建自定义服务商显式带着「代看 = 关」')
  const v4 = [
    { ...official, visionDelegate: undefined },
    { ...long, visionDelegate: undefined },
    { ...school, vision: false, visionDelegate: undefined },
  ]
  const to5 = upgradeProviderConfigs(v4, 4)
  eq(to5[2].visionDelegate, false, '第四版配置升到 5：新增字段写成显式 false（默认关）')
  eq(to5[2].vision, false, '升到 5 不会顺手把「图片输入」打开')
  eq(to5[0].visionDelegate, false, '官方服务商也补上显式 false')
  eq(to5[0].apiKey, official.apiKey, 'Key 原样带走')
  eq(JSON.stringify(upgradeProviderConfigs(v4, 4)), JSON.stringify(to5), '同一输入升两次结果一致（纯函数幂等）')
  eq(
    JSON.stringify(upgradeProviderConfigs(to5, 4)),
    JSON.stringify(to5),
    '已经是第五版形态时再跑一遍什么都不改'
  )
  eq(upgradeProviderConfigs(to5, PROVIDERS_SCHEMA_VERSION) === to5, true, '已是当前版本时原样返回，不再跑升级')
  // 用户已经打开过代看：一个字都不动
  const userOn = [{ ...official, visionDelegate: true }, { ...school, vision: false, visionDelegate: true }]
  const userOnAfter = upgradeProviderConfigs(userOn, 3)
  eq(userOnAfter[0].visionDelegate, true, '用户打开过的代看开关不会被关掉')
  eq(userOnAfter[1].visionDelegate, true, '学校上用户打开的代看开关同样保留')
  eq(userOnAfter[1].vision, true, '升到 5 时内置学校的「图片输入」仍按第四版默认打开（这条升级没变）')
  // 只改仍然等于旧默认的那一项：其它字段一个都不动
  const edited = [{ ...official }, { ...long }, {
    ...school,
    name: 'CSU 网关',
    baseUrl: 'https://gate.csu.edu.cn/api/v1',
    apiKey: 'sk-csu-user-filled',
    models: ['qwen2.5-vl-72b-instruct'],
    model: 'qwen2.5-vl-72b-instruct',
    vision: false,
    thinking: true,
    thinkingOffUnsupported: true,
    params: { temperature: 0.3, topP: 0.9, maxTokens: 999 },
  }]
  const editedAfter = upgradeProviderConfigs(edited, 3)
  eq(editedAfter[2].name, 'CSU 网关', '名字没被覆盖')
  eq(editedAfter[2].baseUrl, 'https://gate.csu.edu.cn/api/v1', '地址没被覆盖')
  eq(editedAfter[2].apiKey, 'sk-csu-user-filled', 'Key 没被覆盖')
  eq(editedAfter[2].model, 'qwen2.5-vl-72b-instruct', '当前模型没被覆盖')
  eq(editedAfter[2].thinking, true, '深度思考没被覆盖')
  eq(editedAfter[2].thinkingOffUnsupported, true, '「不认关闭思考」标记没被覆盖')
  eq(editedAfter[2].params.maxTokens, 999, '参数没被覆盖')
  eq(editedAfter[2].delegateId, OFFICIAL_PROVIDER_ID, '补位服务商没被覆盖')
  eq(editedAfter[2].visionDelegate, false, '唯一新增：代看按新默认写成 false')
  // 2 → 3 → 4 → 5 链路
  const v2 = [{ ...official, visionDelegate: undefined }, { ...school, vision: true, delegateId: undefined, visionDelegate: undefined }]
  const from2 = upgradeProviderConfigs(v2, 2)
  eq(from2.length, 3, '第二版一路升到 5：补上内置长文本')
  eq(from2[1].id, LONG_CONTEXT_PROVIDER_ID, '长文本插在官方后面')
  eq(from2[2].vision, true, '链路里的第四版升级仍生效')
  eq(from2[2].visionDelegate, false, '链路里的第五版升级也生效')
  const from0 = upgradeProviderConfigs([{ ...official }, { ...school, vision: true }], 0)
  eq(from0.length, 3, '没存过版本标记的老配置跑完整条链')
  eq(from0[2].visionDelegate, false, '没存过版本标记的老配置也拿到显式 false')
  eq(upgradeVisionDelegate(to5).every((item, index) => item === to5[index]), true, '第五版升级自身幂等：已是布尔值时对象都不重建')

  // 存储层：跑完立刻落盘、幂等、版本 ≥5 不再写盘
  console.log('\n[image-policy 5] 存储层迁移只跑一次')
  const store = new Map<string, string>([
    ['chat-demo:providers', JSON.stringify([{ ...official, visionDelegate: undefined }, { ...school, vision: false, visionDelegate: true }])],
    ['chat-demo:providers-schema', '4'],
  ])
  const writes: string[] = []
  const fakeStorage = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      writes.push(key)
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
  const globalScope = globalThis as { localStorage?: unknown }
  const hadLocalStorage = 'localStorage' in globalScope
  const originalLocalStorage = globalScope.localStorage
  globalScope.localStorage = fakeStorage
  try {
    eq(readProvidersSchemaVersion(), 4, '读到已存的版本 4')
    const stored: Provider[] = JSON.parse(store.get('chat-demo:providers') as string)
    const migrated = migrateProviders(stored, true)
    eq(migrated[1].visionDelegate, true, '用户已打开的代看开关原样保留（不覆盖用户值）')
    eq(migrated[0].visionDelegate, false, '缺字段的服务商补成显式 false')
    eq(readProvidersSchemaVersion(), PROVIDERS_SCHEMA_VERSION, '迁移后版本号落盘为 5')
    eq(JSON.parse(store.get('chat-demo:providers') as string)[1].visionDelegate, true, '用户值已落盘')
    eq(JSON.parse(store.get('chat-demo:providers') as string)[0].apiKey, official.apiKey, '官方 Key 原样落盘')
    const persistedAfterFirst = store.get('chat-demo:providers') as string
    writes.length = 0
    const reread: Provider[] = JSON.parse(persistedAfterFirst)
    const again = migrateProviders(reread, true)
    eq(again === reread, true, '版本已到 5 时直接原样返回，不再跑升级')
    eq(writes.length, 0, '第二次进入一次存储写入都没有')
    eq(store.get('chat-demo:providers'), persistedAfterFirst, '第二次进入不重写配置')
    eq(store.get('chat-demo:providers-schema'), '6', '版本号不会退回 4（一路升到当前版 6）')
    store.set('chat-demo:providers-schema', 'abc')
    eq(readProvidersSchemaVersion(), 0, '版本标记存坏了按 0 处理（链路不断）')
  } finally {
    if (hadLocalStorage) {
      globalScope.localStorage = originalLocalStorage
    } else {
      delete globalScope.localStorage
    }
  }

  // ---------- 6. 费用口径没回退 ----------
  console.log('\n[image-policy 6] 费用口径不回退')
  eq(isOfficialBaseUrl(school.baseUrl), false, '学校地址不算官方地址')
  eq(estimateCost(school, 'deepseek-flash', { input_tokens: 300, output_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, Date.now()), undefined, '学校轮次仍不估价、不显示费用行')
  eq(typeof estimateCost(official, 'deepseek-flash', { input_tokens: 500, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, Date.now()), 'number', '代看那次官方调用仍按官方单价计价（口径没回退）')
}

/** 直接读草稿store：证明被拦住时用户输入与附件一条都没丢 */
function getDraftText(sessionId: string | null): string {
  return useDrafts.getState().drafts.get(sessionId)?.text ?? ''
}

function getDraftAttachmentCount(sessionId: string | null): number {
  return useDrafts.getState().drafts.get(sessionId)?.attachments.length ?? 0
}
