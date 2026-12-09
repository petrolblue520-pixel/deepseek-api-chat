# 长对话「等回答时卡顿」定位结论（第一步：只定位不改）

口径：产品码一行没动。下面每条给 **是 / 不是 / 证据不足**，并写清「为什么条数 N 变多会把代价放大」和复杂度。
Node 侧实测数字见第三节（同一台机器、同一份 node_modules，脚本口径也写清了）；浏览器侧的放大比必须由探针 _shots/long-chat-perf.mjs 出，本文件只标「预期」。

一句话结论（待探针放大比确认）：**卡顿不是「历史太长所以渲染了太多条」——产品早就只挂末尾 150 条（messageWindow.ts:13）。等回答期间的每帧开销主要由三件事构成：① 每帧一次 store 写入把 App 整棵树扇出重渲染（store.ts:1721-1726 → App.tsx:47-51）；② 正在流式那条回答每次 throttle 放行就整棵 markdown 语法树重解析 + 全部节点 element 重建 + 公式重渲染（Markdown.tsx:30-34、MarkdownAstRenderer.tsx:90-101/235-246）；③ 每次内容增长都在 layoutEffect 里读 scrollHeight / getBoundingClientRect 并写 scrollTop，强制同步布局（MarkdownAstRenderer.tsx:231-233 → MessageList.tsx:96 → MessageList.tsx:111-134、scrollController.ts:106-107）。N 变多时，DOM 侧成本在 N≥150 后基本不再涨，涨的是 O(N) 的纯 JS 与发送时的整份上下文序列化——这部分实测都很小（0.06 ms/帧、0.21 ms/次序列化），所以「历史条数」更像是**次要放大器**，不是主因。**

---

## 一、一条 chunk 到像素，到底经过什么（带行号）

1. SSE 解码：services/api/sse.ts 的 ServerSentEventDecoder 保留残包并切掉已消费前缀（没有 O(n²) 拼接）→ applyEvent（services/chat/reply.ts）按 block 累加，每个事件 O(该回答 block 数)，updateBlock 会复制 blocks 数组。
2. 写 store：store.ts:1436-1441 定义 flush（cancelAnimationFrame + updateReply + streamFlushes.set）；store.ts:1721-1726 每个事件后只在「页面隐藏」时立刻 flush，否则 frame ||= requestAnimationFrame(flush) ⇒ **每帧最多写一次 store（已经合帧了）**。
3. store.ts:262-270 updateReply：messages.map 复制整条消息数组 ⇒ 每次 flush O(会话条数)；store.ts:240-260 updateSession 再复制一层 sessionCache（O(缓存会话数)）。sameSummary 为真时 state.sessions 不换身份（252-258）⇒ 侧栏数据身份稳定。
4. React 扇出：App.tsx:47-51 的 session 选择器每帧返回新对象 ⇒ **App 每帧重渲染** ⇒ 非 memo 的 <Sider/>（Sider.tsx:34）与 SessionView 的 footer 新元素（SessionView.tsx:53-60）跟着重建；MessageList 本身也不在 memo 里（MessageList.tsx:54）。
5. 列表：MessageList.tsx:81 getVisibleMessages（O(全部条数)）、:82 hiddenMessageCount、:83 tailMessages（截到 150）、:87-93 buildMessageVersions（O(全部条数)，不变时返回同一对象）；:300-325 每次 render 新建 150 个消息 element，交给 memo 逐个比较。
6. 消息体：AssistantMessage.tsx:83 有 memo，message/versions 身份不变就 bail ⇒ **只有正在流式的最后一行真的重渲染**。
7. markdown：Markdown.tsx:30 useThrottleMarkdownRender（自缩放节流，MAX_WAIT 2000 ms）→ :31-34 toMdAst 整篇重解析 → MarkdownAstRenderer.tsx:215 memo，但 ast 是新对象 ⇒ :239 用新 nodes 数组调用 MarkdownBlockContentOrDefinitionContent（:158）→ 每块 MarkdownPhrasingContent（:90）也收新 node.children 数组 ⇒ memo 全线失效，整棵树的 element 重建；公式 MathFormula 重跑 katex.renderToString，代码块 CodeBlock 重跑 Prism.highlight（useMemo 依赖 [code, loaded]，code 字符串不变才 bail）。
8. 布局：MarkdownAstRenderer.tsx:231-233 每次 ast.children 变化就调 onUpdate（= scrollToBottom，Markdown.tsx:29/41）→ MessageList.tsx:96 controller.autoFollow → scrollController.ts:240 起，读 measure（MessageList.tsx:111-134：容器 rect + 末条 rect + header rect + scrollHeight/clientHeight/scrollTop）→ scrollController.ts:106-107 写 element.scrollTop = element.scrollHeight ⇒ **每次 markdown 放行 = 至少一轮强制同步布局**。
9. 公式滚动条：useMathScroll.ts:32-50 一个共享 ResizeObserver，每条公式登记「滚动容器 + 所在块级容器」，回调里读 scrollWidth/clientWidth（:120-169 全是强制布局）；:67-101 还挂 document.fonts 的 loadingdone/loadingerror + 「两帧 → fonts.ready → 两帧」的 settleThen。流式行每放行一次，行内公式全部重新注册 + 重新量。

---

## 二、热点清单

| # | 位置 | 结论 | N 放大机制 / 复杂度 |
|---|---|---|---|
| 1 | MarkdownAstRenderer.tsx:90-101, 158-191, 235-246 | **是（主因之一）** | 每次 AST 放行：memo 全被新数组破掉（MarkdownPhrasingContent 收 node.children 新数组、Block 层收 ast.children 新数组），该条回答的节点数 M 全部重建 element；O(M)/次，与 N 无关、与「这条回答多长」成正比 |
| 2 | Markdown.tsx:30-34 + services/markdown/parse.ts | **是（主因之一）** | 每次放行把整篇回答从头重解析（不是增量）；整段流式累计 O(L²/放行间隔) —— 实测整条 2529 字回答逐 chunk 解析一遍共 23.69 ms |
| 3 | MarkdownAstRenderer.tsx:231-233 → MessageList.tsx:96,111-134 → scrollController.ts:106-107 | **是（主因之一）** | layoutEffect 内读 3 个 rect + scrollHeight/clientHeight/scrollTop 再写 scrollTop ⇒ 每次放行强制同步布局；布局范围随挂载行数（150 行上限）与 KaTeX 节点数增长，**浏览器侧量级未知，探针必测** |
| 4 | App.tsx:47-51（session 选择器）+ MessageList.tsx:54 未 memo | **是（放大器）** | 每帧一次全树扇出；扇出本身 O(组件数)，但把 #5/#6/#7 每帧都点着一次。store 已经在 store.ts:1721-1726 合帧到每帧一次，所以是「每帧一次」而不是「每 chunk 多次」 |
| 5 | Sider.tsx:34（未 memo）+ Sider.tsx:129 onDelete={() => setDeleting(session)} | **是（次要）** | 新闭包破 SessionItem 的 memo（SessionItem.tsx:41）⇒ 每次 App 扇出把侧栏 K 条会话行全部重渲染；O(K)/帧。修法：Sider 包 memo + onDelete 换成 (id) => 稳定回调 |
| 6 | SessionView.tsx:53-60（footer 新元素） | **是（次要）** | footer 每次是新 React 元素 ⇒ MessageList 即便加 memo 也 bail 不掉；ChatInput 有 memo 且 props 是字符串 id，能 bail |
| 7 | MessageList.tsx:81,83,87-93（getVisibleMessages / tailMessages / buildMessageVersions） | **是（次要，纯 JS）** | 三个都是 O(会话全部条数)/render：getVisibleMessages 先 new Map(全部消息) 再走链（branches.ts:18-35）；buildMessageVersions O(N) 且约 3N 次分配（branches.ts:40-74）。实测 N=400 三件合计 0.061 ms/帧 |
| 8 | useMathScroll.ts:32-50, 120-169 | **是（随回答变长放大）** | 每次放行：流式行的每个公式宿主重新 observe + 回调读 scrollWidth/clientWidth（强制布局）+ settleThen 排 4 帧；O(该条公式数)/次 |
| 9 | AssistantMessage.tsx:150 传 sources={view.sources} | **是（次要）** | 空数组也是真值 ⇒ parse.ts 的引用角标 findAndReplace 每次放行都全文扫一遍；O(文本节点数)/次。改成 sources?.length ? sources : undefined 即可跳过 |
| 10 | MathFormula.tsx + katex renderToString | **是（随回答变长放大）** | 见 #1：节点重建后 memo 比的是新 node 对象 ⇒ bail 不掉，重跑 renderToString。单行内公式实测 0.099 ms、单块级 0.279 ms |
| 11 | CodeBlock.tsx + Prism.highlight | **是（次要）** | 同一 memo 失效链；代码字符串不变时 useMemo 仍能 bail（依赖 [code, loaded]），所以比公式便宜（实测 11 行 TS 块 0.069 ms） |
| 12 | 全局 CSS 没有任何 contain / content-visibility（全库 grep 命中 0） | **证据不足（但要治）** | 150 行窗口内没有布局/绘制隔离，视口外 130 多行的布局与绘制不能被浏览器跳过；实际影响要探针的 LayoutDuration/RecalcStyle 放大比说话 |
| 13 | 流式期间的无限 CSS 动画：ReplyArea.module.css:47（shimmer 2s infinite）、:109（pulse 1.5s infinite）、AssistantMessage.module.css:34（fading 0.9s infinite） | **证据不足** | 每帧都有样式/绘制活计，叠加在 #1-#3 上；量级小，探针长任务里看不出来就只能标存疑 |
| 14 | 每 chunk 多次 store 写入？ | **不是** | store.ts:1721-1726 已 rAF 合帧，每帧最多一次 updateReply |
| 15 | 每 chunk 写 IndexedDB / localStorage？ | **不是** | persist 只在 787/875/911/924/962/988/1012/1288/1413/1478/1636/1651/1823 这些点调用，流式中途不写盘；bindChatPersistence（store.ts:377-403）还会跳过 streamFlushes 里的 id |
| 16 | store.ts:272-311 persist → db.saveSession | **是（但只在流式结束，一次）** | 结构化克隆整条会话 + storedSummary 把全部消息 flatMap 一遍算 fileIds ⇒ O(全部条数+字数)；实测同规模 JSON 序列化 0.207 ms（N=400），structured clone 更贵但只付一次。它决定「回答结束后那一下」，不决定「等回答期间」 |
| 17 | 发送时的上下文构造：reply.ts:342-400 getContextRounds / toRequestMessages、store.ts:1101-1136 prepareFiles | **是（只影响发送→首字）** | **没有任何条数上限**，整份历史都进请求体 ⇒ payload 随 N 线性涨（N=400 约 150-250 KB）；发送那一刻还要 O(N) 建 messages + 图片内联读 IDB。探针记 requestBytes / requestMessages |
| 18 | SSE 解码缓冲 | **不是** | sse.ts 残包保留 + 切掉已消费前缀，没有每 chunk 重拼整包 |
| 19 | UserMessage / MessageFile | **不是（但有毛刺）** | UserMessage.tsx:21 有 memo；MessageFile.tsx:21,28 挂载读 IDB + createObjectURL、卸载 revoke（不漏），但没 memo ⇒ 历史附件卡只在挂载那一次付 IDB 读，属于「打开首屏」而非「等回答」 |
| 20 | 输入框 textarea 镜像 div | **不是** | ChatInput 无镜像 div；自适应用高度靠 effect 读 scrollHeight（ChatInput.tsx:100-112），且 ChatInput 有 memo（ChatInput.tsx:56-59）⇒ 流式期间不随帧重渲染 |
| 21 | digestNote / 图片转写 | **不是** | 只在看不了图的服务商发送那一刻算，不在每帧路径 |
| 22 | 打开会话首屏（IDB 反序列化 N 条） | **证据不足（要测）** | loadSession 反序列化 400 条（约 150-250 KB）+ 挂 150 行 + 首屏布局；这是「打开就卡一下」那条独立病，探针的 open 段专测 |

---

## 三、Node 侧实测（不是猜的，但也不等于浏览器）

口径：脚本在 official-chat-demo 目录下跑，**直接 import 真包**（micromark + gfm + micromark-extension-llm-math + katex + prismjs + mdast-util-*），产品侧函数是**逐字抄的类型剥离副本**（本地 typescript@7.0.2 没有 transpileModule，只能这样）；每档跑多次取 p50。

| 测什么 | 数字（ms） |
|---|---|
| 一条 2529 字回答（含 1 个代码块 + 行内公式 + 长段落）整篇 toMdAst | p50 0.557，p95 0.58，max |
| 同一条里全部公式 katex.renderToString | p50 0.532 |
| 同一条：解析 + 公式 + Prism + 引用角标扫描 合计 | **p50 1.361，p95 1.58，max 2.54** |
| 单个行内公式 / 单个块级公式 | 0.099 / 0.279 |
| 11 行 TS 代码块 Prism.highlight | 0.069 |
| 整条回答按每 chunk 重解析一遍（42 chunk，2529 字） | **合计 23.69 ms**（1664 字 41 chunk → 17.87 ms）⇒ 总解析量随长度平方增长 |
| 每帧 store 路径：updateReply + getVisibleMessages + tailMessages + buildMessageVersions | N=40 0.013 / N=160 0.022 / **N=400 0.061** / N=1200 0.231 |
| 同规模 JSON.stringify(session) | N=40 0.017 / N=160 0.064 / **N=400 0.207** / N=1200 0.697 |
| 400 vs 40 的放大比（Node，纯 JS） | updateReply 4×、getVisibleMessages 8×、buildMessageVersions 6.2×、每帧 JS 合计 4.69×、序列化 12.18×、storedSummary 4× |

读法：N=400 时**每帧纯 JS 只有 0.06 ms**，占 16.7 ms 帧预算的 0.4% ⇒ 「O(N) 的 JS 遍历」不可能单独造成肉眼卡顿。真正的放大只能在浏览器侧：布局/样式重算范围、KaTeX DOM 规模、以及 #1/#2/#3 那三次每次放行的整树重建。探针就是去量这个。

---

## 四、探针要回答的问题（本文件不下结论的部分）

1. N=40 → 160 → 400 的**放大比**（帧间隔 p50/p95/max、长任务数/最长、LayoutDuration/RecalcStyleDuration/ScriptDuration/TaskDuration、发送→首字、流式中打字延迟）。
2. N=160 与 N=400 是否几乎相同（若相同 ⇒ 放大来自「挂载行数上限 150」这件事，DOM 侧到顶了；用户提的「上方不渲染」已经做了）。
3. 打开首屏随 N 的放大（IDB 反序列化 + 150 行首屏布局）。
4. Profiler 自耗时归因（单文件产物是压缩名，要组件名得 --page 指 dev 包）。
5. 关掉动画 / 无 contain 的影响不在第一版探针里，标存疑。


---

## 五、指挥官复核后补的一条（我漏了，已确认成立）

### 23 | MessageList.tsx:75-79 + messageWindow.ts:15 | **是（放大器，且是"150 行零隔离"最疼的时刻）** |
windowCount 只在「切会话」时重置为 150，点一次「显示更早的消息」就 +150（growWindowCount / MESSAGE_WINDOW_STEP），**只增不减**。
⇒ 用户上滑翻过历史之后再发消息等回答，挂载行数不再是 150，而是 300 / 450 / 更多；此时每帧的协调、布局失效与（若上了 contain 之前的）绘制面都按行数放大。
复杂度：每帧 O(windowCount)，而 windowCount 单调递增到用户切会话为止 —— 这是唯一一条「同一个会话里越用越卡」的机制，与 N 无关、与用户行为有关。
探针已加一幕：同一份 N=400 历史，基线 150 行 vs 宽窗（连点「显示更早」把 windowCount 抬到 ≥600 ⇒ 400 行全挂），用真滚轮事件回到最下方后同样走完整流式，结果里单独给 windowAmplification（逐指标）。
修法与代价见 long-chat-plan.md 第 1 节 F 与 H。

### 顺带记下的两条撤回

- 「按帧合并流式 chunk 写入」：**作废**（store.ts:1725 已是 frame ||= requestAnimationFrame(flush)）。
- 「每 chunk 写盘要节流」：**不需要**（见第 15、16 条）。

---

## 六、第一跑（2026-12-02 18:27）**作废**：探针污染了自己的测量

指挥官从 Profiler 归因里抓出来的硬伤，我确认成立。原始数据另存 **_shots/long-chat-perf-result-contaminated-2026-12-02.json**。

### 污染证据（宽窗那一幕，采样 200 µs，总 7509 ms）

| 归因 | 自耗时 |
| --- | --- |
| (program) | 2436 ms |
| (idle) | 2183 ms |
| querySelectorAll | **587 ms** |
| querySelector | **390 ms** |
| probeStopVisible @ (inline):34 | **255 ms** |
| getBoundingClientRect | 188 ms |

探针侧 DOM 轮询吃掉 ≈1.2 秒，而 (idle) 只有 2.18 秒 ⇒ **每 6 秒里约 1 秒是探针在干活**；而 perChunkTaskMs 用的是 TaskDuration 差 ÷ chunk 数，**这部分全被算进「产品每 chunk 成本」**。
更要命的是污染量随 DOM 规模涨：probeStopVisible 40 行 27 ms → 400 行 255 ms，**与「行数放大」同向**，所以「每 chunk 主线程 14.2 → 23.7 → 39.7 ms（1.67×）」这条最好看的结论有相当一部分是探针自造的。

### 作废范围（重测前不许写进任何结论）

- **全废**：perChunk*Ms、streamTask/Layout/Recalc/Script、frameGap*、chunkLand*、longTask* / busyRatio、typing* / idleTyping、sendToFirstCharMs、windowAmplification、amplification 里所有耗时类键。
- **半废**：openMs（挂行判定也在同一条 rAF 里查 DOM；40 vs 400 的对比不可信；160 vs 400 之间还勉强可比，因为两者 DOM 规模相同、探针自耗也相同）。
- **仍可用（不是耗时量）**：DOM 规模 2523 → 8657 → 8664 节点（160 与 400 几乎相同 ⇒ **150 行窗口封顶确实生效**，这是「上方已经不渲染」的直接证据）；挂载行数 40 → 150 → 150；请求体 17.5 KB / 68.9 KB / 171.9 KB 与 messages 41 / 161 / 401 ⇒ **上下文无条数上限**（第 3 节那条「另一个病」）被证实。

### 根因（我自己的代码）

SEED 里那条常驻 rAF：每帧跑 querySelectorAll("button") + querySelectorAll("[data-message-id]") + last.querySelectorAll(".ds-markdown") + querySelector("textarea")，并且**从文档加载起就一直跑**，不限于测量窗口。

### 改法（已改完，两道门过；等指挥官重跑）

1. **测量窗口内零页面侧轮询**：常驻 rAF 整条删掉。挂行判定、首字判定、流式结束判定全改 MutationObserver，命中立刻 disconnect。
   - 挂行：body 上观察到消息列出现后，改观察 column 的 childList，用 MutationRecord 的 addedNodes / removedNodes 计数，**每批零 querySelector**（只在发现消息列时查一次 childElementCount 做基准）。
   - 首字：观察 column 的 childList/subtree，只看「最后一行里出现有字的 .ds-markdown」，命中即 disconnect（一次 O(小) 判定，不是每帧）。用户那条消息走 UserMessage.tsx:126 的纯文本气泡、不含 .ds-markdown，所以不会被新 user 行误触发。
   - 流式结束：只观察「发送/停止按钮所在那一行」的 childList + aria-label + title，停止按钮出现→消失即 streamEnd 并 disconnect。没判到就用 mock 写完时刻兜底并**判红报错**（不静默）。
2. **帧时间戳**：只在 ARM_FRAMES 武装的窗口里跑，每帧只做 performance.now() + push，一次 DOM 都不查；并在结论里注明「含探针一帧一次的 rAF 开销」。
3. **新增探针自耗对照幕**：同一页面同样观察者，**不发请求**空跑 --idleMs（默认 8000 ms），得 taskMsPerSecond / script / layout / recalc 四个速率；流式一幕的 metrics 窗口按 ms×秒数扣掉，JSON 里 **grossMetrics / selfCostShareMs / netMetrics 三套都留**，放大比对毛值与净值各算一遍。**若扣完 400 行 vs 150 行的放大比没了，就照实说没了。**
4. **12/12 幕全红的附件判据**：根因是我把 attachmentIndex 写成 3（奇数 = 回答消息），附件只会被挂到 user 消息分支上 ⇒ 一条附件卡都没渲染过。已改成「挂在末窗内的最后一条 user 消息上」（attachmentIndex = 末窗内最大偶数下标），N=40/160/400 与宽窗都能挂上；判据本身**保留硬判**（imgs ≥ 1 且 imgsLoaded ≥ 1）。
5. 三道自检、__probeDoc 新文档凭证、IndexedDB 回读条数硬判、mock 地址闸 **一律没动**。

重跑后新增的判据行：每幕都会打「探针自耗对照（不发请求空跑 X ms，帧记录器 Y 帧）：主线程 Z ms = R ms/s」，以及每 chunk 主线程的 **毛值 / 净值** 两个数。


## 七、2026-12-02 实现轮（P1-P5 已落码；P6 跳过；P7 冻结）


门禁：tsc --noEmit 退出 0；删 _test-out 重建后 node _test-out/test.js 退出 0，1602 条 ok / 0 FAIL（基线 1516，新增 86 条）；
node _shots/i18n-count.mjs 退出 0（zh 306 == en 306，顺序不一致 0 处，本轮没碰 i18n）。


### P1 别再每 chunk 强制同步布局


- MessageList.tsx：跟随的几何读数只有 containerTop / anchorOffset / clientHeight 三个不随内容涨的量被缓存进 geometryRef，
  重取时机 = ResizeObserver 报告「滚动容器自身」尺寸变化 + window resize + 断点切换 + 切会话（作废标记）；
  measure() 每帧只剩一个必现读的量（这条回答自己的 rect），从原来的 3 次 rect + 3 个几何量 + 写后回读降到 1 rect + scrollTop/scrollHeight。
- 更关键的一处：Markdown 的 onUpdate（原来在 layoutEffect 里同步量 rect）改成「什么都不做」，
  跟随统一由观测 content 的 ResizeObserver 在绘制前那一步裁决。于是 React 提交路径上一次 rect 都不读，
  一帧最多一次测量、一次 scrollTop 写入（原来 Markdown 与 RO 各量一遍）。
- 风险面（只能靠 lead 的浏览器复测确认）：内容高度不变但希望跟随的场景不再自动跟随 —— 推不出这种场景（要跟随就得内容变高），
  但「打字机最后一段不涨高度却想贴底」这类边界我没有实测依据。


### P2 别再整篇重解析 markdown


- 新增 services/markdown/blocks.ts：splitMarkdownBlocks（安全块边界，纯函数）+ commonBlockPrefixLength + parseMarkdownIncremental（纯函数，缓存不可变进出）。
  未变化的块直接搬上一轮的 node 数组 ⇒ node 身份跨帧不变。
- 切块的不切清单：围栏未关、两个美元符或方括号的展示公式未关、pre/script 这类能跨空行的 HTML 原始块未关、
  下一行缩进 4 格以上、上一块是列表项且下一行零缩进以外或也是列表项（松散列表必须合成一块），
  以及**正文里有引用式链接 / 脚注的定义行就整篇不切** —— 定义行会让前面块里的 [x][home] / [^1] 变成节点，
  单独解析前面那块拿不到定义，形状与整篇解析不等价（离线断言第一条就把这条抓出来了）。
- MarkdownAstRenderer.tsx：抽出 MarkdownBlock（memo）逐块渲染，key 仍按块下标；Markdown.tsx 换成增量入口；
  AssistantMessage.tsx 的 sources 为空数组时不传（空数组是 truthy，会照旧把整篇正文扫一遍 [citation:N]）。
- 新断言 _test/markdown-blocks.test.ts：21 个 fixture 的「逐块 == 整篇」、每个 fixture 再按 7 字符步进（真实回答再按 1 字符）
  流式喂入后与整篇等价、未变化块的对象身份 ===、文本没长时一块都不重解析、disableLink / sources 变化必须作废缓存、
  sources 空数组与不传各自独立缓存（行为不同）、退化输入；另有源码守卫：渲染层必须过 memo、CSS 只许 layout style 不许 paint。


### P3 消息行布局隔离


- AssistantMessage.module.css 的 .message 与 UserMessage.module.css 的 .container 各加 contain: layout style。
  没加 paint：会裁掉气泡阴影、悬停浮出的卡片与 KaTeX 展示公式的横向滚动条。
- **没上 content-visibility**：它要可靠的 contain-intrinsic-size，而消息行高度从几十像素到几千像素都有，
  判据是「上滚 / 回到最下方 / 滚动条长度」三件事都不跳，这必须真浏览器量；我被明令不许自己跑浏览器，
  所以按指令留在只含 contain 的状态，并由断言守住「不许出现 content-visibility 声明」。
- 副作用已核：contain: layout 会把行变成绝对定位后代的包含块；行内所有 absolute 元素（附件缩略图 overlay/reason、
  思考块的 ::after 与 .dot、工具行的 ::before）都另有 position: relative 的父层，Tooltip 走 createPortal，落点不受影响。


### P4 windowCount 只增不减


- messageWindow.ts 新增纯函数 shrinkWindowCount（只收不涨：比首屏还窄的窄窗原样返回）；
  MessageList 在「贴底跟随 + 没在输出 + 刚没点过显示更早」时收回到 MESSAGE_WINDOW_SIZE，
  并在写回窗口的 useLayoutEffect 里按新 scrollHeight 重新钉一次底（贴底时顶上摘 D 像素、最大滚动位置也少 D 像素，视口内容不动）。
- 断言 12 条（_test/message-window.test.ts 追加）：幂等、不撑大窄窗、收缩后最后一条仍在、
  收缩前后末尾一屏逐条相同（这就是「不许跳」的纯函数形态）、隐藏条数与提示重新回来。


### P5 扇出


- Sider 包 memo；删除入口从 onDelete={() => setDeleting(session)} 改成稳定的 requestDelete，
  SessionItem 的 prop 改成 (session) => void 由它自己回传（否则每帧每条会话现造闭包，memo 必被击穿）；
  SessionView 的 footer 用 useMemo 固定；MessageList 包 memo（footer 不固定就白包）。


### 探针净额账修好了


- metricsDelta 本来就已经乘过 1000 换成毫秒，msOf 又乘了一次 1000 ⇒ 自耗被记成 234730 ms / 8 秒，
  净扣减全被夹到 0。现在直接用毫秒值，并加了一条硬断言：自耗 taskMs 大于这一幕墙钟时长就判红（下一个人再犯会当场炸）。
- 顺带把 --check=1 与 node --check 都重跑过，退出码都是 0。


### P6 为什么跳过（可选那项）


- 每帧重量所有公式的路径本来就被 P2 掐了：MathBlock / CodeBlock 的 memo 生效后 contentKey 不变，
  useMathScroll 的内容变化 effect 根本不会再跑，共享 ResizeObserver 也只在尺寸真变时回调。
- 剩下能省的是「观测盒只有高度变了就别重量」，但 display 公式的判定读的是 scrollWidth（内容宽），
  它能在观测盒宽度不变时变化 ⇒ 按宽度未变跳过会有「该出滑条没出滑条」的风险，且这条只能在浏览器里验。
  可选 + 不能自验 + 收益不明，故不动，留在这里备查。


## 八、P4 两版设计都被否的复盘 + 150 行档变差的假设（2026-12-02，第二轮）


### 8.1 缺陷原样


探针宽窗幕 FAIL：扩窗后行数没到位 {rows:150, target:400, clicks:12} —— 连点 12 次「显示更早的消息」，挂载行数死在 150。
用户视角就是「点了没反应 / 刚展开立刻又缩回去」。


### 8.2 第一版为什么错（我写的「贴底 + 没输出 + 锚点已消费就收回 150」）


链路：loadEarlier 记锚点 → 布局副作用消费完把 loadAnchorRef 置 null → 判定条件全部成立 → 收回。
两个致命点：
1. 用户点「显示更早」的那一刻本来就贴着底，「当前贴底」根本不能当作用户意图的信号；
2. 翻页的锚点补偿写完 scrollTop，落点又正好在底部区域（用户点之前就在最底部，锚点≈0），
   于是 scroll 事件把模式判回 follow，同一轮之内条件再次成立 —— 自己把刚扩的窗口收回。
我的 loadAnchorRef 守卫只在「锚点还没消费」这一小段生效，同一轮内就被清掉了，等于没守卫。
更本质的是第二版设计被指挥官指出的：即使修好时序，「上滑读过更早内容后回到最底部就收回 150」
本身也是内容凭空消失 —— 用户往上再滚，那些行已经在脚下没了。这比卡顿糟。


### 8.3 现在的语义（已实现）


- messageWindow.ts 新增 MESSAGE_WINDOW_MAX = MESSAGE_WINDOW_SIZE * 3（450）与纯函数 boundWindowCount(current, max)：
  只削超过上限的部分，上限以内一行都不动，也永不撑大；旧的 shrinkWindowCount 已删除。
- MessageList 判定：!streaming && pinned && 锚点未消费完绝不削；削完仍走 shrinkRepinRef 按新 scrollHeight 重新钉底。
- 语义：用户显式往前翻 = 尊重，最多累积三屏；到顶削最上面的 ⇒ 最坏挂载行数是有界常量 450，不再无上限。
  这条防线的依据就是 cpu4 挂 400 行那一幕：帧 p95 44.6 ms、最差帧 616 ms、长任务 17 个、打字 p95 34.8 ms。
- 断言（_test/message-window.test.ts 第 6/7 节，24 条）：上限以内原样返回（幂等、不撑大、不缩小、窄窗不被撑大）、
  超上限削到上限、哨兵「连点两次到 450 + 贴底 ⇒ 一行不少」、连点六次请求 1050 只留 450 且永不掉回 150、
  削减后末尾一屏逐条相同（不跳）、最后一条不被摘掉、隐藏条数与「显示更早」提示仍在；
  源码守卫：判定必须走 boundWindowCount、必须带锚点守卫、shrinkWindowCount 不许回来。
- 探针（我来跑，改完 node --check 与 --check=1 都是 0）：宽窗幕不再期望「点开 400 行」，
  改成点到请求窗口越过上限、断言行数稳定在 min(count, 450)（±1），并明写这一幕测的就是最坏挂载行数；
  两条哨兵硬判据：翻出来的行掉回首屏 = FAIL、行数越过上限 = FAIL。
  **注意**：--counts=400 时历史只有 400 条 < 上限 450，封顶无从观察（这几行测的是全挂载 400 行），
  探针会明确打提示；要真验封顶得把 counts 抬到上限之上（例如 --counts=600）。


### 8.4 150 行档「最差帧 214→279、最长长任务 162→261 变差」的假设（只记不改，等 repeat=3 / repeat=2 的数据）


1. **RO 单入口的相位**：跟随改成只由观测 content 的 ResizeObserver 裁决。RO 回调排在 rAF 之后、绘制之前，
   而 React 18 的提交可能落在同一渲染步RO 派发之后 —— 那一帧的高度变化就没人钉底，要等下一帧的 RO 或下一个 chunk
   才补上，表现是「偶发落后一帧」；如果那一帧同时有长任务，就把 p95 与最差帧往上顶。
   40 行档反而变好（29.98→25.01、最差帧 310→170）说明总量确实降了，剩下的差异更像尾部相位。
2. **几何缓存让钉顶基线偏**：anchorOffset / containerTop 只在容器尺寸变化时重取。如果标题栏在会话内高度变了
   （比如出现「重新生成」条、附件重试条）而滚动容器高度没变，RO 不报，缓存的基线就旧了，
   computeStreamingAnchor 算出的落点偏差会让 scrollTop 多写或少写一截，多出来的那截又触发一次 scroll → 一次布局。
3. **单重复噪声**：BEFORE 那份是 repeat=3 的中位数，我这轮只 repeat=1；最差帧与最长长任务都是单样本极值，
   本身方差极大（同一矩阵两幕的最差帧 170 与 279 差 1.6 倍）。可能根本不存在退化。
4. **P3 的 contain 让布局代价换地方付**：contain: layout style 把每行的布局子树隔开，
   单次布局变便宜但**触发次数**没变；如果 Chromium 因此不能把多次小改合并成一次全页布局，
   长任务个数与最长的一个可能不变甚至略涨。这条要靠 Performance 里 Layout 次数与均耗才能定。
5. 若要归因，最省事的一次实验：临时把 MessageList 的 RO 跟随改回「onUpdate 里同步量」再跑 cpu4 宽窗一幕，
   两个数一比就知道是不是相位问题。


## 九、首屏退化与「增量只在流式走」（2026-12-02 第三轮）


指挥官 3 重复对照（改前 / 改后都是 3 重复）：每 chunk 脚本时间 N=40 −24%、N=160 −37%、N=400 −13%、宽窗 −10%，
打字延迟 −1~13%，宽窗长任务 3→2 —— P2 方向确认有效。旧基线 pdf-pages 58/0、paste 61 ok、gesture-check 12 通过 0 失败，行为没改坏。
代价是打开会话首屏慢了 10~24%：
  N=40 挂 40 行 180.5→223.6、N=160 挂 150 行 512.0→563.1、N=400 挂 150 行 463.8→554.6、N=400 宽窗 465.0→567.4（ms）。


原因很直白：增量解析在「只解析一次」的场景里是纯开销 —— 多付一次 splitMarkdownBlocks 与逐块前缀比对，
而它省下的「同一批 node 被一帧帧重算」只在流式期间才存在。


修法（只改 Markdown.tsx 一处）：useMemo 里选路 —— loading 为假直接 toMdAst 整篇返回（连块数组都不分配，
顺手把上一轮流式留下的缓存丢掉），只有 loading 为真才 parseMarkdownIncremental；loading 进依赖，
于是流式转完成的那一次重新走整篇，形状必然与整篇一致，不留「最后一次增量比整篇多个把节点」的形状差。


为什么不会在结束时炸一次全列表重解析：MessageList.tsx:423 传的是 streaming && index === lastIndex，
loading 是**每条各自**的，历史消息一直是 false、依赖不变、memo 不重算；只有尾条在完成那一刻多解析一次（一次，几毫秒）。


新增断言 45 条（总数 1614 → **1659**，0 FAIL）：21 个 fixture「按 5 字符喂到最后与整篇重解析逐节点一致」（完成时刻不跳形）、
21 个 fixture「换一个实例重新整篇解析结果一模一样」（形状不依赖实例）、源码守卫 3 条：
非流式必须有 toMdAst 且 if (!loading) 提前 return（那条路根本不分配块数组）、
toMdAst 调用排在 parseMarkdownIncremental 之前（loading 为假走不到增量）、loading 必须在 useMemo 依赖里。
门禁：tsc 0、删 _test-out 重建 0、node _test-out/test.js 0（1659 ok / 0 FAIL，全套跑完 3 s）、i18n 0（306==306）。


## 十、oxlint 收尾：curly 16 条清零（2026-12-02 第四轮）


node node_modules/oxlint/bin/oxlint src：改前 Found 0 warnings and 21 errors ⇒ 改后 **Found 0 warnings and 5 errors**。
补花括号的 16 处：src/services/markdown/blocks.ts 11 处（indentOf 的 if/else-if/else、countDelimiters 的反斜杠判定、close() 的 push、
rawTag 关闭、mathOpen 翻转、isBlank 后 push、commonBlockPrefixLength 的 while、optionsSignature 的早返回、children 展平的 for-of），
src/services/extract/pdfFonts.ts 5 处（:255-259 那串转义映射；指挥官数的 4 处，实际 5 处，都在同一个 if/else-if 链上）。
零行为变化，只加花括号。剩下 5 条历史遗留按指令一条没动：ProviderSettings.tsx:354（no-dynamic-delete）、
errors.ts:144（no-control-regex）、attachments.ts:241 / pdfPages.ts:272 / store.ts:1359（no-console，故意的诊断输出）。


### 顺手做的两次变异实验（值一记）


1. 我补花括号时手滑把 indentOf 的 else-if 链拆成了两条独立 if（第一个分支命中后立刻走 else break），
   **这种改法全套 1663 条断言一条都不会红**，是我逐段看改动才抓出来的。原因：解析选项里关掉了 indented code，
   缩进判定只是「敢不敢切块边界」的保守守卫，缩进算成 1 还是 4 在这些形状上切与不切解析结果同形。
   ⇒ 结论：indentOf 的累积精度目前没有断言覆盖，它是防御性的，改它要小心，别指望测试兜底。
2. 为确认断言网不是纸糊的，做了一个必然致命的变异：让 indentOf 恒返回 99（任何行都不许切）。
   测试当场崩：ok 从 1663 掉到 914，红在「没有定义行时照旧切块」，退出码 1。
   ⇒ 断言网对「切块逻辑真的变了」是敏感的；文件已按 sha256 校验原样还原（70f9a33182cdff9f）。


新增一条 fixture「缩进四格的懒续行」（盯 indentOf 的切块边界），断言基线 1659 → **1663**。
门禁：oxlint 5 errors（目标）/ tsc 0 / 删 _test-out 重建 0 / node _test-out/test.js 0（1663 ok、0 FAIL、全部通过）/ i18n 0。
