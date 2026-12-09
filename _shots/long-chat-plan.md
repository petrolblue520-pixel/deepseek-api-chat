# 长对话「等回答时卡顿」修法预研（第二步预案；本文件只是文档，产品码一行没动）

> **⚠️ 2026-12-02 数据作废公告（指挥官判红，我确认）**：第一跑探针在 SEED 里每帧查 DOM，探针自耗随挂载行数增长（40 行 27 ms → 400 行 255 ms，宽窗一幕合计约 1.2 秒），**把「行数放大」的量自己造了出来**。
> 因此下列数字在重测前**一律不得当作方案依据**：每 chunk 主线程 14.2 / 23.7 / 39.7 ms、「行数放大 1.67×」、样式 1.88×、脚本 1.71×、长任务 3×、打字 1.55×、发送→首字 1.53×、openMs 2.33×。
> 探针已改成「测量窗口内零页面侧轮询 + 每帧只读 performance.now() + 新增不发请求的探针自耗对照幕（扣减后同时报毛值与净值）」，等重跑。**本文件里所有「待探针 windowAmplification」的判据在拿到扣净后的数据前，都只是待验证的阈值，不是结论。**
> 仍然成立的事实（与耗时无关，不受污染影响）：150 行窗口封顶生效（160 条与 400 条的 DOM 规模都是约 8660 节点、挂载 150 行）；请求体随条数线性增长（17.5 KB / 68.9 KB / 171.9 KB，messages 41 / 161 / 401）⇒ 第 3 节「上下文无上限」那条另一个病被证实。


## 0. 三条前置事实（决定下面每条的排序）

1. **窗口化早就有**：messageWindow.ts:13 MESSAGE_WINDOW_SIZE = 150、MessageList.tsx:75-79 只在切会话时重置、MessageList.tsx:285-299 的「显示更早的消息」入口。⇒ 指挥官提的「上方不渲染、上滑才加载」**已经是现状**（第 4 节按你要求直说它治什么、不治什么）。
2. **合帧早就有**：store.ts:1725 就是 frame ||= requestAnimationFrame(flush)，每帧最多一次 store 写入；也没有每 chunk 写盘。⇒ **「按帧合并流式写入」这条作废**，我不往这个方向做任何方案。
3. **全库 CSS 零 contain / 零 content-visibility**（src/**/*.css grep 命中 0）⇒ 150 行（宽窗可到 400 行）挂载范围内没有任何布局/绘制隔离。

复测口径（每条改动都同一条探针复跑，只看三组数）：
- 等回答期间：每 chunk 平均主线程耗时（perChunkTaskMs）、帧间隔 p95/max、长任务数与占空比、流式中打字 p50/p95；
- 条数放大比 400/40（amplification.ratio）；
- 行数放大比（windowAmplification：宽窗 400 行 ÷ 基线 150 行，逐指标）——**这一组是 F 条（contain）的判生判死**。

功能门禁照旧：tsc --noEmit；删 _test-out 重建后 node _test-out/test.js（基线 1516 ok / 0 FAIL）；node _shots/i18n-count.mjs（306==306 且顺序 0 处不一致。本文件的改动原则上不碰 i18n 文案）。

---

## 1. 候选修法（按「改动最小 → 最大」排，每条量化或明确否定）

### A. 引用角标扫描：空 sources 不扫（1 行，风险最低）
- 改哪：AssistantMessage.tsx:150 的 sources={view.sources} 改成有来源才传（view.sources.length ? view.sources : undefined）；parse.ts:22-40 保持「sources 为空直接返回原文」。
- 为什么快：空数组也是真值 ⇒ 每次 markdown 放行都对全文所有文本节点跑一遍 findAndReplace 角标扫描。这条活计包含在实测「2529 字回答：解析+公式+Prism+角标 = p50 1.361 ms」里。
- 量化：非搜索回答（绝大多数）每次放行省掉一次全文扫描；对整段流式（实测累计 23.69 ms 的解析族）预计 5%-15%。**绝对值小，但它是一行代码。**
- 风险：几乎没有——角标只在有 sources 时出现。
- 怎么验：_test 里搜索/引用相关用例 + 手工发一条联网搜索的回答，确认角标与来源卡还在。

### B. Sider 不再被扇出击穿（约 3 行）
- 改哪：Sider.tsx:34 组件包 memo；Sider.tsx:129 的 onDelete={() => setDeleting(session)} 换成稳定回调（传 session.id，或由 SessionItem 自己把摘要回传）。破掉 SessionItem.tsx:13 memo 的正是这个新闭包。
- 为什么快：App.tsx:47-51 的 session 选择器每帧返回新对象 ⇒ App 每帧重渲染 ⇒ <Sider/> 跟着重建 ⇒ 每个会话行的 onDelete 都是新函数 ⇒ **侧栏 K 行每帧全量重渲染**（groups / totalCost 的 useMemo 挡不住子元素重建）。
- 量化：每帧少掉 K 行 × 每行约 15 个节点的 diff。10 个会话 = 150 次 diff/帧，100 个会话 = 1500 次/帧。**与消息条数无关、与会话数成正比**——它是「会话多就卡」那条线，但在同一帧里抢预算。
- 风险：低。要确认改名 / 删除确认框 / 选中态 / 费用小计仍刷新（props 变了 memo 照样重渲染）。
- 怎么验：Profiler 里 Sider 每帧 render 次数应为 0；手工验重命名、删除、切换会话高亮、费用显示。

### C. MessageList 包 memo + footer 元素稳定（约 4 行）
- 改哪：MessageList.tsx:54 包 memo；SessionView.tsx:53-60 的 footer 用 useMemo 固定（依赖 session.id 与真正用到的状态）。
- 为什么快：MessageList 现在不在 memo 里，且 footer 每次都是新元素 ⇒ 即使给 MessageList 加 memo 也会被 footer 击穿。这条是 B / G 的**配套**。
- 量化：单独做收益≈0（MessageList 反正要跟 session 变），配套做才让 B、G 的成果不被每帧灌回来。
- 风险：低。footer 里 ScrollToBottomButton 显隐、ChatInput 的 sessionId 不能被锁死。
- 怎么验：「回到最下方」按钮显隐、输入框随会话切换、移动端键盘视口。

### D. 滚动跟随别每帧读 3 个 rect（中等，局部；砍的是「强制同步布局次数」）
- 改哪：MessageList.tsx:111-134（measure：容器 rect + 末条 rect + header rect + scrollHeight/clientHeight/scrollTop），以及 MarkdownAstRenderer.tsx:231-233 → MessageList.tsx:96 autoFollow → scrollController.ts:240 起、:106-107 写 scrollTop 这条链。
- 为什么快：每次 markdown 放行都在 layoutEffect 里连读 3 个 getBoundingClientRect + 3 个滚动几何，再写 scrollTop；**每一次读都是强制同步布局**（把这一帧攒下的样式与布局活儿当场算完）。挂载 150 行（宽窗 400 行）+ KaTeX 子树时，一次强制布局的成本随行数涨。
- 具体三步：
  1. header 高度缓存：只在 isMobile / 抽屉形态 / 标题节点变化时重取（现在每次 measure 都读）；
  2. 用 ResizeObserver 回调里 entry.contentRect.height 算增量，替代读 scrollHeight（MessageList.tsx:145-155 那两个 observer 本来就在观察 content 与 scroll）；
  3. 同帧多次 autoFollow 合并成一次（现在 layoutEffect 与 ResizeObserver 各叫一次）。写 scrollTop 保留一次（跟随必需）。
- 量化：**每帧强制同步布局从 3-4 次降到 0-1 次**。换多少 ms 要探针的 LayoutDuration 说话；如果等回答窗口里 LayoutDuration 占 TaskDuration 主体，这条直接进前三。
- 风险：钉顶模式（computeStreamingAnchor 要 itemTop/itemHeight）依赖被缓存掉的读数 ⇒ 失效点必须挂全：新消息出现、版本切换（MessageList.tsx:158-174 的 restoreScroll）、键盘视口与移动端地址栏收缩、切会话、扩窗（loadEarlier）。
- 怎么验：手工四条——贴底等回答不掉帧、流式中上滑能接管不被拽回、点「回到最下方」、切换回答版本不跳位；探针复跑看 LayoutDuration / RecalcStyle / 帧 p95。

### E. markdown 块级增量 + 稳定 key（中大；**按实测数是最大的一刀**）
- 现状：Markdown.tsx:30-34 每次 throttle 放行把**整篇**重解析；MarkdownAstRenderer.tsx:158-191 的 memo 被「新数组」全线击穿（Block 层收 ast.children、MarkdownPhrasingContent:90 收 node.children，每次都是新数组）⇒ 这条回答的所有块与行内节点 element 重建，公式重跑 katex.renderToString、代码块重跑 Prism.highlight。
- 改法（两步，可分两次上）：
  1. **小改（先上）**：块序列 key 按节点内容生成（类型 + 序号 + 文本前缀），并给 BlockContent / PhrasingContent 一个浅比较 comparator（nodes 长度 + 每项 type/text），让未变的块直接 bail。注意 MarkdownPhrasingContent.tsx:97 现在是 key={index}，换成内容 key 时同文本重复节点要拼出现次序，避免 key 冲突。
  2. **中改（后上）**：toMdAst 之前按「最后一个未闭合块」切一刀：已完成块的 AST（连同 sources / disableLink 这些解析参数）按 消息 id + 块源文本 缓存；流式时只重解析尾部，已完成块复用缓存节点。缓存命名空间用 cacheKey（消息 id），Markdown.tsx:37 的 key={cacheKey} 语义不变。
- 量化（有实测底）：2529 字回答「解析+公式+Prism+角标」p50 1.361 ms（p95 1.58）；整段流式按 chunk 重解析累计 **23.69 ms**（O(L²)）。块级增量后每次放行只解析尾部 1-3 块 ⇒ 单次放行预计 1.36 ms → 0.2-0.4 ms，整段累计预计 23.7 ms → 5-8 ms，**约 3-5 倍**；DOM 重建面同时从「整条回答」缩到「尾部一块」，样式重算与布局失效面跟着缩（这部分要探针 RecalcStyle / Layout 数说话）。
- 风险：表格、列表、代码围栏跨 chunk 增长时块边界会动（未闭合块必须整体重解析，判定错就出现半个表格）；引用角标依赖整篇 sources，缓存块不能吞掉后来才到齐的引用；katex 共享 ResizeObserver（useMathScroll.ts:32-50）按元素登记/摘除，复用节点要保证不重复登记。
- 怎么验：新增 _test 用例（同一篇文章分块解析与整篇解析 AST 等价；未闭合围栏/表格不进缓存）；探针复跑看每 chunk 主线程耗时与帧 p95；对照 long-chat-perf-n400-base.png。

### F. 消息行加 contain（1 行 CSS，但视觉与滚动风险最高；判据在宽窗幕）
- 改哪：MessageList.module.css / AssistantMessage.module.css / UserMessage.module.css 给消息行加 contain: layout style（**先不要 paint**）。
- 为什么快：把「流式那一行高度变化」引起的样式与布局重算关进行内，其余 149（或 250+）行不参与。这条直接打**行数放大比**：若宽窗幕（400 行）的 perChunkLayoutMs / 帧 p95 明显高于基线（150 行），F 就是把 O(挂载行数) 压成 O(1 行) 的那个开关。
- 量化：**待重测**（第一跑数据因探针污染作废）。阈值保留：rows 150→400（2.67×）时**扣净后的** perChunkLayoutMs 或帧 p95 涨 ≥ 2× ⇒ F 升级为必修；几乎不涨 ⇒ F 降级为可选，只做窗口常量那条。判据我给死：**rows 150→400（2.67×）时 perChunkLayoutMs 或帧 p95 涨 ≥ 2× ⇒ F 升级为必修**；几乎不涨 ⇒ F 降级为可选，只做窗口常量那条。**探针数据没回来前我不给 F 排序。**
- 风险（写清楚，别踩）：
  - contain: paint 会裁剪溢出：公式横向滚动条（useMathScroll 的 track / thumb）、附件卡 hover 按钮、来源悬浮卡 HoverCard、focus 环、BranchSwitcher 浮层都可能被切掉 ⇒ 不要一上来加 paint。
  - contain: layout 影响基线对齐与「相对行定位」的浮层。
  - **content-visibility: auto + contain-intrinsic-size 慎用**：视口外不渲染 ⇒ scrollHeight 变估算值 ⇒ 滚动条跳动、上滑时内容出现引起跳动；而且和 scrollController 读 scrollHeight 做贴底/钉顶（scrollController.ts:96、:106-107、:274）直接对冲——自动跟随拿估算高度算距离会抖。要上必须连滚动锚定一起改，属第二阶段。
- 怎么验：探针 --wide=all 那一组的行数放大比必须显著下降；手工回归公式横向滚动、附件 hover、来源悬浮卡、长会话滚动条手感。

### G. 流式那条不进 session.messages（结构最大；**我把它排在指挥官列的第一位之后**）
- 改法：新流式正文写进单独的 draft/streaming 切片（按 sessionId 索引），流式期间 session.messages 里那条保持引用不变（或等结束再入栈），MessageList 只为流式行渲染 draft 切片。
- 为什么可能快：每帧不再复制整条 messages 数组（store.ts:262-270）、不再产生新 session 对象（App.tsx:47-51 选择器身份稳定）、MessageList 三趟 O(N)（:81 / :83 / :87-93）与 150 次 memo 比较不再每帧跑。
- **量化与我真实的判断（按你要求直说）**：这条砍掉的量，Node 侧实测 N=400 只有 **0.061 ms/帧**（updateReply + 三趟遍历合计），N=1200 也才 0.231 ms —— 占 16.7 ms 帧预算的 0.4%-1.4%。React 侧「150 个 element 重建 + 150 次 memo 比较」我还没实测，但从 memo 能 bail 的事实看是纯 JS 的 diff 常数级。**所以它不该是第一优先**：真正贵的在 E（整篇重解析+全节点重建）和 D（强制同步布局）。G 的实际价值是**把每帧扇出关掉，让 A/B/C/E 的成果不被每帧击穿**。
- 风险（最宽的一条，逐条）：
  - 中断落盘：现在靠 streamFlushes + persist（store.ts:377-403 会跳过流式中的 id）与 settleInterrupted 收尾；正文搬到 draft 切片后，刷新 / 崩溃 / 关页面时**必须仍有一条落盘的半成品**，否则「刷新后回答没了」。
  - 停止生成：要把 draft 落成 stopped 消息并保留已收块。
  - 切会话 / 多会话并发流式：切片按 sessionId 隔离，并随会话卸载清理。
  - 版本与分支：BranchSwitcher、buildMessageVersions（branches.ts:40-74）、selectVersion 要求这条在 messages 里有位置和 parentId / selectedChildId。
  - 重新生成 / 续写：toRequestMessages 与 prefix 判定读的是 messages。
  - 搜索与跳转：MessageList.tsx:240-275 的 jump 按 messages 找目标。
  - 费用统计与持久化摘要：persist 与 storedSummary 的 fileIds / usage 取数路径。
- 怎么验：先把六条回归用例写出来（流式中刷新 / 关页 / 停止 / 切会话 / 重新生成 / 切版本），再动代码；探针复跑看每帧 JS 与归因里 react-dom 份额。
- 结论：**留着，排在 E、D 之后**；若探针把大头指到 react-dom 协调 / ScriptDuration，立刻升到第一。

### H. 对「上方不渲染、上滑才加载」的正面回答（一个常量 + 一处逻辑）
- 现状已做：只挂末尾 150 条（MessageList.tsx:75-83）+ 点「显示更早」按 150 递增（messageWindow.ts:15）。
> **2026-12-02 已实现为「只封顶不收回」**：MESSAGE_WINDOW_MAX = 150×3 = 450，纯函数 boundWindowCount 只削超过上限的部分，
> 上限以内一行都不动。中途试过的「贴底就收回 150」被实测否掉（会把用户翻出来的内容从脚下抽走），复盘见 findings 第八节。
- **但有两个真问题**（你的直觉指对了地方，只是已经做了一半）：
  1. windowCount **只增不减**（MessageList.tsx:75-79 只在切会话时重置）⇒ 用户上滑翻过历史之后再等回答，挂载行数就是几百行，这是「零隔离」最疼的时刻（探针宽窗幕专门量它）。可改：扩窗只作用于本次浏览，回到贴底或开始流式时回落到 150 —— **代价是滚动锚定**（行数骤减会让 scrollTop 语义变化，MessageList.tsx:196-199 的 loadAnchorRef 逻辑要一起改；做不好就是「上滑读完再一发消息页面跳一下」）。
  2. 挂着的 150 行没有任何 contain ⇒ 见 F。
- 直接把 MESSAGE_WINDOW_SIZE 从 150 降到 40-60：**能减**每帧 element 重建 / 协调与首屏布局面，是**一行改动**；代价实打实——上滑读历史要多点几次「显示更早」、跨窗口边界的搜索命中要扩窗（已有 MessageList.tsx:247-251 的扩窗路径）、图片与公式在扩窗时集中加载会有一波突发、滚动条手感变化。
- **虚拟列表（react-virtuoso / tanstack-virtual 那一类）我不建议**：它治「打开超长会话首屏卡」，不治「等回答时每帧的解析与强制布局」。代价清单：滚动锚定、图片与公式异步高度引起的跳动、a11y 与键盘可达性（屏读器顺序）、浏览器 Ctrl+F 与站内搜索跳转要自建、移动端惯性滚动与地址栏交互、分支选择器定位。真要上，也应该排在 E / D / F 之后，用探针数据决定。

### I. 流式期间的 infinite CSS 动画（可选，收益小）
- ReplyArea.module.css:47（shimmer 2s infinite）、:109（pulse 1.5s infinite）、AssistantMessage.module.css:34（fading 0.9s infinite 的三个点）⇒ 每帧都有样式与绘制活计压在正在长高的那条回答上。
- 改法：prefers-reduced-motion 降级，或流式期间降频 / 改一次性。
- 风险：观感（用户会怀疑「是不是卡住了」）。验证：长任务占空比与打字 p95 是否变化——预计很小，**标存疑**。

---

### H-补：往前翻的上限只在贴底时削，「连点七次停在中间」不封（2026-12-02 已拍板：不动）


- 现象：boundWindowCount 的触发时机是「贴底跟随 + 没在输出 + 锚点已消费」，所以用户连点七次「显示更早」
  之后停在中间不动，窗口就停在 1050 行 —— 严格说「最坏挂载行数是有界常量 450」在这条路径上不成立。
- 拍板：**不动**。要真收就得把上限写进点击路径（growWindowCount 直接不许超过 450），
  代价是用户连点四下之后「点了没反应」（入口还在、行数不再涨），把可感的卡顿换成可感的失灵，不值当；
  而且只要他滚回最底部，窗口就会自动削回 450，现实里几乎够不到那个状态。
- 依据：实测 cpu4 挂 400 行的尾部是帧 p95 44.6 ms、最差帧 616 ms、长任务 17 个 —— 封在 450 已经吃掉了大头，
  再为一条几乎走不到的路径加交互失灵，收益不成比例。

## 2. 我否定的（含你撤回的那条）

| 提议 | 结论 | 依据 |
|---|---|---|
| 按帧合并流式写入 | **否定（你已撤回）** | store.ts:1725 已是 frame ||= requestAnimationFrame(flush)，每帧最多一次 |
| 每 chunk 写盘要节流 | **不需要** | 流式中途不 persist；bindChatPersistence（store.ts:377-403）还跳过流式中的会话 id |
| 「上方不渲染、上滑才加载」当成新事做 | **已是现状** | messageWindow.ts:13、MessageList.tsx:75-83 与 :285-299；见 H |
| 上虚拟列表 | **暂不做** | 治「首屏打开卡」，不治「等回答时每帧」；代价见 H |
| markdown 解析丢 Web Worker | **暂不做** | 解析实测 0.56 ms/整篇，postMessage 的结构化克隆比这贵；E 做完再评估 |

## 3. 另一个病（别混进卡顿判据；2026-12-02 已单列为第 6 节「待用户决定」）

发送时上下文**没有任何条数上限**：getContextRounds 与 toRequestMessages（reply.ts:342-400）把整份可见历史都塞进请求，prepareFiles（store.ts:1101-1136）还会按历史里的图片张数逐张读 IndexedDB 内联成 data URL。
后果是「发送→首字」随 N 线性变慢，以及 **token 花费线性上涨**。探针的 stream.requestBytes / requestMessages / requestPromptChars 会给量级（N=400 预计 150-250 KB）。
**独立议题**：真要治要先定「截断 / 摘要 / 长上下文服务商」的产品口径，牵涉服务端 400（CONTEXT_LENGTH_EXCEEDED）与真金白银，**不要和卡顿一起动**。

## 4. 我建议的落地顺序（每步单独可回滚，每步同一条探针复测）

1. A（1 行）+ B（3 行）+ C（4 行）→ 复跑：每 chunk 主线程耗时小幅下降，归因里侧栏与扇出份额消失。
2. E 的小改（稳定 key + 浅比较 comparator）→ 每 chunk 主线程与帧 p95 明显下降（预期 1.5-2 倍）。
3. D（去强制同步布局）→ LayoutDuration 与帧 p95 下降；手工四动作回归。
4. E 的中改（块级增量缓存）→ 整段流式解析量从 23.7 ms 级降到 5-8 ms 级。
5. F（contain: layout style）→ 仅在宽窗放大比显著时做，用 --wide=all 复测。
6. H（windowCount 回落 + 窗口常量下调）→ 仅在第 1-5 步之后仍有明显「行数放大」时做，且必须先解决滚动锚定。
7. G（draft 切片）→ 只有探针把大头指到 react-dom 协调 / 每帧 JS 时才动；动手前六条回归用例先写好。
8. I（动画降级）→ 收尾。

每步硬门禁：tsc --noEmit 退出 0；删 _test-out 重建后 node _test-out/test.js 保持 1516 ok / 0 FAIL（新增用例则基线相应增加）；node _shots/i18n-count.mjs 保持 306==306 且顺序 0 处不一致。

## 5. 还没验的（等探针数回来再定，别提前写代码）

- 等回答窗口的耗时构成：Script / Layout / RecalcStyle 各占多少（决定 D 与 F 的排序）。
- 行数放大比是否显著（决定 F 与 H）。
- 发送→首字随 N 的放大（决定第 3 节优先级）。
- 打开首屏随 N 的放大（IDB 反序列化 vs 150 行首屏布局）。
- 移动端与低端 CPU（--viewport=mobile --cpu=4 各跑一组）是否改变排序。
- Profiler 归因在压缩包上只能到「文件:行」，组件级归因要 --page 指 dev 包再跑一遍。
- 宽窗回落（H-1）的滚动锚定代价我只是推理，没实测。


## 6. P7 发送上下文无上限：待用户决定（2026-12-02 起冻结，实现阶段一行没动）


事实（探针两次实测的非时间量，可信）：请求体随条数线性涨，41 条 17.5 KB、161 条 68.9 KB、401 条 171.9 KB。
代码位置：services/chat/reply.ts 第 342-400 行把整条会话的可见消息原样交给 toRequestMessages，
没有任何条数或长度上限。改这里就是改「发给模型的内容」= 改行为 + 改花费，不属于性能修复的授权范围。


### 6.1 先把钱算清楚（单价取自 src/services/pricing.ts 的官方价目表，高峰价；空闲时段一律半价）


- 401 条的 171.9 KB 请求体里正文占大头，粗算 5-6 万字符；中文在 DeepSeek 分词下约 0.6-1 token/字，
  取量级 3.5-5.5 万 token/轮（这是估算，不是接口返回的 usage）。
- deepseek-flash：未命中输入 2 元/百万 → 一轮约 0.07-0.11 元；缓存命中输入 0.04 元/百万 → 一轮约 0.0014-0.0022 元。
  同一会话连续追问的前缀基本都命中缓存，所以「全量历史」的真正代价不是钱，是延迟与窗口占用。
- deepseek-v4-pro：未命中 9 元/百万 → 一轮约 0.32-0.50 元；命中 0.3 元/百万 → 一轮约 0.011-0.017 元。
- 结论：**别为了省钱擅自截断**。要动这里的理由只能是「上下文窗口装不下」和「首 token 延迟」，
  401 条约占 128K 窗口的三分之一，千条级会话会撞上限（撞上是 400，界面已有上下文超长的提示）。


### 6.2 三个方案与各自的代价


- 方案甲：什么都不动（现状）。
  · 花费：如上，缓存命中后每轮输入几乎不花钱。
  · 风险：会话越长首 token 越慢；千条级会撞上下文上限，撞到只能新开会话；
    服务端前缀缓存一旦失效（改早先的消息、切换版本、重新生成）就按未命中价重来一遍。
  · 好处：发给模型的内容一个字不变，零行为风险。


- 方案乙：滑窗 + 自动摘要（超过 K 轮把更早的压成一段摘要放在最前）。
  · 花费：摘要本身要调一次模型，输入就是被压掉的那段（401 条那次约 3.5-5.5 万 token）,
    flash 未命中价约 0.07-0.11 元一次，摊到每 K 轮一次；此后每轮输入从 5 万降到几千 token，
    即使全按未命中算也从约 0.1 元/轮降到 0.01 元/轮量级。
  · 风险：这是三个里唯一「模型会忘记东西」的方案 —— 摘要丢了细节，用户回头问「第三条里那个数字」就会答错；
    摘要什么时候生成（每轮？每 K 轮？只在超限那一次？）也都是行为改变；还要决定老会话是否补摘要。
  · 需要用户拍板：K 取多少、摘要用哪个模型（用 flash 便宜但更容易丢细节）、是否允许自动摘要。


- 方案丙：硬截断，只发末尾 K 条 + 一句「更早的对话已不在上下文中」的说明。
  · 花费：每轮输入固定上界（K 条），最省也最可预期；实现最小。
  · 风险：比乙更粗暴，早期立下的约束（「用中文」「按这个格式」）会直接消失，长会话一致性最差；
    而且用户看不见边界在哪，只会觉得「它忘了」，投诉面比乙大。
  · 需要用户拍板：K、是否连同附件说明一起截断、界面要不要写明「本次发送了最近 K 条」。


- 方案丁（我倾向的先做这一步）：不改发给模型的内容，只把用量摆到明面上 + 给用户一个手动开关。
  · 花费：零（不调模型、不截断）；界面加一条「本次请求约 X 万 token / 占窗口 Y%」，
    再给一个「本次不带更早的消息」的开关，减不减由用户点。
  · 风险：只是多一处界面信息；不动请求内容，所以不碰花费与行为，i18n 需要新增两个键（zh 与 en 同序）。
  · 需要用户拍板：要不要显示、开关放在输入框上方还是会话菜单里、开关是否记住。


### 6.3 一句话结论


钱不是理由（前缀缓存把全量历史的输入压到几乎不要钱），窗口与首 token 延迟才是。
所以在用户没点头之前：乙、丙都不做；要做只做丁，它不改变发给模型的内容。
本轮实现（P1-P5）没有触碰 reply.ts 与请求组装路径，请求体大小与改前完全一致。
