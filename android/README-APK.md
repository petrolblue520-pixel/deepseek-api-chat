# DeepSeek API · Android APK

一个 **Java WebView 壳**：把 `official-chat-demo/dist` 打进 APK 的 `assets/www`，
用应用内 `http://127.0.0.1:17890` 的极简静态服务器加载。**安装后不依赖电脑、局域网或 Node**，
所有 API 请求由手机直接发出。

## 安装

1. 把 `DeepSeek-API-v1.3.apk`（或 `android\DeepSeek-API.apk`，两者逐字节相同）传到手机
   （USB / 聊天软件 / 网盘均可）。当前版本 **versionCode 4 / versionName 1.3**，大小 2,014,139 B（1.92 MB），
   SHA-256 `f07d28853ad8ebf0f62fbdd7587cfe78e01a40003caa9c3c73ab9fbe2a6a5e42`。
2. 点击安装；系统提示「未知来源」时，允许文件管理器或浏览器安装未知应用。
3. 打开「DeepSeek API」。

- **历史版本 `DeepSeek-API-v1.1.apk` / `DeepSeek-API-v1.2.apk` 仍保留在仓库根目录**（未覆盖）；
  日常装当前版即可（同一个 debug keystore 签名，可直接覆盖升级）。
- 最低 Android 8.0（API 26），targetSdk 34，已签名（debug keystore，可直接侧载）。
- 建议把 **Android System WebView / Chrome** 更新到较新版本；应用用到 `fetch` 流式、
  IndexedDB、`Object.hasOwn`、`Array.prototype.at` 等现代特性。

## 首次配置（设置 → 服务商与模型）

1. **学校集群**：填真实接口地址（含 `/v1`）、API Key、模型名，点「确定」；
   网关不支持 `GET /models` 时点「仍然保存」。
2. **DeepSeek 官方**：填官方 API Key，模型保持 `deepseek-flash`（图片转写需要视觉模型）。
3. 回到 **学校集群**，把「补位服务商」选成 **DeepSeek 官方**。

之后：

- 普通文字、文字回答 → 学校集群；
- 图片 → 官方先转写成文字，再由学校回答（转写会复用，重新生成不重复花官方 token）；
- 打开「智能搜索」→ 整轮官方（搜索 / 边想边搜 / 读链接）；
- PDF / Word / PPT → 整轮官方；
- **只有 DeepSeek 官方**（`api.deepseek.com`）的轮次才显示费用估算（如 `￥0.02`）；
  学校集群 / 自建网关**不计价、也不显示费用行**；图片转写用的官方 token 计入本轮
  （费用口径 2026-11-18 修订，见《项目状态存档.md》第 7.1、16 节）；
- 导出历史 → 系统「保存到…」对话框；**导入历史对话 → 设置 → 数据管理 → 导入历史对话**（会显示进度，
  并**覆盖本机全部对话**，见下节）；
- 搜索历史对话 → 侧栏「搜索对话」，对本机**全部会话**边搜边出（会话标题 / 提问正文 / 附件名 /
  回答正文），点结果直接跳回那条消息（命中在别的分支时先切分支）。

配置只存在这台手机的应用数据里（localStorage / IndexedDB），不会同步到电脑。

## 导入历史对话

`设置 → 数据管理 → 导入历史对话` 选一个之前导出的 `deepseek_data-*.zip`，弹窗点「确认导入」后开始：

- **导入时会显示进度**：解压阶段是百分比（`正在导入 N%`，按包内各条目解压后的字节数算）；
  解压完进入收尾（回填附件类型 + 把数据搬进正式库）时，进度条变成滑动的不确定态并显示
  **「正在替换本地数据…」**。
- **导入会覆盖本地全部对话**：它会**替换本机全部历史对话与附件**，所以导入前先弹一次「确认导入」；
  失败会清掉暂存、原有数据保留。想留住当前对话，先「导出历史」。
- 图片多 / 包大时手机上会慢一些（几百 MB 的包可能要一两分钟），导入期间尽量别切走应用或锁屏。

## CORS（重要）

应用页面的源是 **`http://127.0.0.1:17890`**。学校网关必须允许跨域，且放行
`Authorization` / `x-api-key` 头与流式响应；如果网关用的是固定白名单，请加入
`http://127.0.0.1:17890`（或直接 `*`）。DeepSeek 官方 `api.deepseek.com` 正常允许浏览器跨域。
学校网关是 `http://` 也可以（APK 已允许明文流量，页面本身也是 http）。

## 拍照 / 相册多选（1.2 新增）

壳按 `WebChromeClient.FileChooserParams` 分流（注意：平台 API 叫 `isCaptureEnabled()`，
没有 `getCaptureAsBoolean()`）：

| 网页 `<input>` | 壳的行为 |
| --- | --- |
| `accept="image/*" capture="environment"` | 直接起系统相机 `ACTION_IMAGE_CAPTURE`，**不带** `EXTRA_ALLOW_MULTIPLE` |
| `accept="image/*" multiple` | `ACTION_GET_CONTENT` + `image/*` + `EXTRA_ALLOW_MULTIPLE`，chooser 里额外加一个「拍照」入口 |
| 扩展名列表（`.pdf,.docx,…`）/ 没写 accept | 维持原来的 `ACTION_GET_CONTENT` + `*/*`；只有当每一项都能可靠映射成 MIME 时才追加 `EXTRA_MIME_TYPES`，认不出的扩展名（`.md` / `.py` 等）一律**不过滤**，保证「文件」入口不回退 |

- **上限**：图片单批 20 张（超出取前 20 并打 `Log`）；文档条数不限制，交给 Web 侧的 50 上限。
  多选结果同时解析 `getData()` 与 `getClipData()`。
- **文件名后缀**：相册 / 相机回来的 `content://` 常常没有扩展名。壳会按 MIME 把图拷进自家 cache
  并起一个带正确后缀的名字（`IMG_<时间>_<随机>.jpg`），再把这个 `content://` 交回网页；
  名字本来就对的、或超过 32MB 的，原样交回不拷。
- **HEIC/HEIF**：Android 9（API 28）及以上由壳用 `ImageDecoder` 转成 JPG 再回传；
  **Android 8.x 没有 HEIF 解码器，HEIC 会原样交回，Web 侧提示「格式不支持」，请先手动转成 JPG**。
- **CAMERA 权限**：清单里声明了 `CAMERA` + `<uses-feature ... required="false">`（无相机设备照样能装）。
  一旦声明了 `CAMERA`，系统在 `ACTION_IMAGE_CAPTURE` 上就会强制检查授权，
  所以壳在起相机前会**运行时申请**一次（拒绝两次后不再打扰，自动退化成相册选图）。
  除 CAMERA 外没有新增任何权限，**没有**存储权限、**没有** `requestLegacyExternalStorage`。
- **PhotoProvider**：工程没有 AndroidX（`javac` + `d8`，classpath 只有 android.jar），
  `androidx.core.content.FileProvider` 用不了，所以自己写了 `PhotoProvider extends ContentProvider`，
  authority = `com.deepseek.apiclient.fileprovider`，URI 里的路径是 base64url 编码的文件名，
  `openFile()` 只允许落在 `cache/shots` 内。拍照写盘发生在**本应用进程**里，
  因此 Android 8~14 全程不需要存储权限，也不会抛 `FileUriExposedException`。
- **临时文件**：照片写在 `Android/data/com.deepseek.apiclient/cache/shots`，
  启动时清掉 6 小时前的，`onDestroy` 时全清。
- **不卡死**：取消 / 相机被杀 / 文件没写出来 / 选择器起不来，每条路径都会把
  `onReceiveValue(null)`（或有效值）交付且只交付一次。

## 搜索历史对话（全库会话搜索）

侧栏顶部的「搜索对话」是**跨会话**搜索（不是网页搜索）：

- **范围**：所有历史会话的标题、提问正文、附件名、回答正文。思考块、工具块、服务端模板文案**不搜**。
- **流式**：不建索引，按「最近更新」倒序逐条读 IndexedDB，扫到一个就渲染一个；
  输入有 150ms 防抖，改词 / 关面板会取消上一次搜索。
- **上限**：单条消息最多 2 段上下文、单会话 8 条、总计 100 条；超出会提示「结果过多，只显示前 N 条」。
- **跳转**：点结果行 → 打开该会话并滚到那条消息（闪一下高亮）；命中在别的分支时先切分支再定位。
- 键盘 / 触屏：↑↓ 选行、回车跳转、Esc 关面板；手机上是抽屉，选中后自动收起。

> 这一节对应 Web 源码与 `android\assets\www` 里的 `main.ea39b5d2.js`（已发布的 1.3 包内是 `main.09ac8a3c.js`）。
> **当前发布的 `DeepSeek-API-v1.3.apk`（versionCode 4）已带上**。
> **历史**：`DeepSeek-API-v1.2.apk` 旧包里还没有（它内含 `main.59ec92ed.js`），
> 见《项目状态存档.md》第 17、18 节。

## 输入框回车行为（手机端 / 桌面端）

输入框**按平台分开**，与工业界移动端惯例一致：

| 平台 | 回车 | Shift+回车 | 发送方式 |
| --- | --- | --- | --- |
| **手机端**（宽度 < 768px，含 APK 里的 WebView） | **换行**（不发送） | 换行（不发送） | **只能点右下角发送按钮** |
| 桌面端（≥ 768px） | 发送 | 换行 | 回车或发送按钮 |

- 手机端回车不再被 `preventDefault`，就是普通换行；面板、键盘、草稿都不受影响。
- **输入法不受影响**：中文 / 日文组字期间（`isComposing`，或 Safari 的 `keyCode === 229`）的回车
  一律不发送、也不当成换行，交给输入法选词。
- 判定口径集中在 `src/components/chatInput/composerKeys.ts` 的纯函数里
  （`shouldSendOnComposerKey` / `isImeComposing`），编辑已发消息的输入框用同一套判定。

## 侧滑手势（手机端）

手机端的历史菜单栏（侧栏）可以用手指开合，不必去够左上角的按钮：

| 从哪里起手 | 手势 | 结果 |
| --- | --- | --- |
| 对话窗内，**屏幕左半屏**（不含正中点） | 向右滑**超过屏幕 1/3**，松手 | 划出历史菜单栏 |
| 历史菜单栏（抽屉）已打开，**屏幕右半屏**（含正中点） | 向左滑**超过屏幕 1/3**，松手 | 收回抽屉，回到对话窗 |
| 起手位置不对（左半屏左滑 / 右半屏右滑） | 滑多长都不算 | 不动，保持原状态 |
| 起手位置对，但没滑够 1/3 | 松手 | 回弹到原状态 |

- **起手区各占半屏**：拉开用**左半屏**、返回用**右半屏**（两个方向对称，拇指落在哪半边就用哪半边）。
  手指正好落在屏幕正中（`x = 0.5 × 屏宽`）算**右半屏**：可以用来返回，**不能**用来拉开。
- **两条边界都不含等号**：位移正好等于 `1/3` 屏宽**不算超过**（要滑过头一点），一律**松手**才判定。
- 抽屉是**跟手**的（跟着手指走），松手后剩下的距离由动画补完，**不会停在半开的位置**。
- **竖向滑动不会误触发**：手指以纵向为主时整段交给正文滚动；代码块、宽表格也能自己横向滚。
- 滑动刚结束时的那一次点击会被列表吞掉，**不会误点选到会话**。
- **是否启用只看输入设备，不看窗口宽度**：触屏（`(hover: none) and (pointer: coarse)`，手机 / 平板）
  才挂载这套手势；**电脑用鼠标时哪怕把窗口拖到 320px 宽也滑不出历史对话**（旧实现按宽度挂载，
  桌面拖窄 / 分屏 / 小窗时鼠标右滑也能拉出来，2026-11-28 已修）。判定集中在
  `src/app/deviceMode.ts` 的 `shouldEnableSwipeGesture()`，壳内 WebView（UA 带 「; wv）」额外兜底放行，
  免得个别 ROM 的 WebView 把媒体特性报错成 hover/fine 时把手机手势一起丢掉。
- **鼠标 / 触控笔的历史对话入口**：窄窗（<768px）走顶栏**三条杠**按钮 + 点遮罩关闭；
  宽窗（≥768px）侧栏常驻，收起后左上角还有展开按钮。四种组合（触屏/鼠标 × 窄/宽）都有可用入口。

> 对应 Web 源码 `src/components/sider/swipeGesture.ts` / `useSwipeDrawer.ts`，对应 `assets/www` 里的
> `main.ea39b5d2.js`；**历史**：`DeepSeek-API-v1.2.apk` 旧包里没有这套手势。

**本节描述的是最新未打包的 web 产物；已发布的 1.3 安装包仍是旧的起手 / 距离数值**
（1.3 包内含 `main.09ac8a3c.js`：起手只有屏幕左侧 1/4 以内才算、且两个方向都要滑过半屏才提交）。

## PDF / 文档上传（没有后缀也能传）

Android 的「文件」入口交回来的 `content://` **经常没有扩展名**，这时 WebView 也拿不到 MIME 类型
（`File.type` 是空串，Blink 只从文件名推）。以前这种情况会在**请求发出之前**就被按后缀拒掉，
界面只报「格式不支持」—— 文件本身其实没问题。现在改成**看文件内容补后缀**：

| 文件 | 怎么认 |
| --- | --- |
| PDF | 文件头是 `%PDF-` |
| Word / Excel / PPT（`.docx` / `.xlsx` / `.pptx`） | 是 zip，且第一个条目是 `[Content_Types].xml`，再看包内目录（`word/` / `xl/` / `ppt/`） |

- 认出来只**换一层文件名包装**（内容一个字节都不动）；原有后缀已经在白名单里时**原样不动**。
- 认不出来才维持「格式不支持」；老式 `.doc`（不是 zip）**认不出来**，仍需文件名自带后缀。
- 补名**只做在 Web 侧**，APK 壳没有改动（用户决定）。
- PDF / Word / PPT 整轮走**官方 API**（`purpose=rich_layout_recognition` 版面解析），这一点没变。

## 上传失败看原文

附件卡片上传失败后，卡片里会多一个「查看错误详情」：

- 点一下 → 在卡片内展开一行 **`HTTP 400 · <服务端原文>`**；再点一下收起。
- 原文是**纯文本**，可以长按选中复制；超过 **400** 个字符会截断并补 `…`。
- 断网 / 请求根本没发出去时没有状态码，只显示「网络错误」。
- 点「查看错误详情」**不会**顺手触发卡片的「点击重试」。
- 原文同时会以 `console.warn("[upload] failed: …")` 打到控制台，真机可以 `adb logcat` 或
  `chrome://inspect` 捞。
- 已知：**消息时间线里已发出的附件卡不显示原文** —— 上传失败的文件根本不会变成消息，
  这个入口主要就在发送前的草稿卡片上。

## 重新构建

前置：JDK 21、Android SDK（build-tools + platform）、Python 3（用于规范化 APK 条目）。
脚本默认找 `E:\SDK_addedbymyself` 和本机 JDK 21，可改参数：

```powershell
cd android
.\build-apk.ps1
```

流程：复制最新 `dist` → `aapt2` 编译/链接 → `javac` → `d8` → 加 `classes.dex` →
Python 规范化条目（`assets/...` 用正斜杠、`resources.arsc` 保持 stored）→ `zipalign` →
`apksigner` 签名 → 输出 `DeepSeek-API.apk`。

- 签名用 `android/debug.keystore`（首次构建时从用户目录复制或自动生成）。
  **升级安装必须用同一个 keystore**，否则要先卸载旧版。
- 改 Web 端代码后先在 `official-chat-demo` 里构建 `dist`，再跑本脚本。
- 出正式版本时记得先改 `AndroidManifest.xml` 的 `versionCode` / `versionName`（当前为 **7 / 1.5**），
  再把 `android\DeepSeek-API.apk` 另存为 `DeepSeek-API-v<版本>.apk` —— **历史包不要覆盖**（v1.1 / v1.2 都还在）。

## 结构

```
android/
├── AndroidManifest.xml
├── build-apk.ps1          # 不依赖 Gradle 的打包脚本
├── normalize_apk.py       # aapt2 反斜杠条目 + resources.arsc stored
├── debug.keystore         # 侧载签名（保留好，升级要用）
├── res/mipmap-xxxhdpi/ic_launcher.png
├── java/com/deepseek/apiclient/
│   ├── MainActivity.java  # WebView、拍照/相册多选/文件选择、导出保存桥、外链
│   ├── LocalServer.java   # 127.0.0.1:17890 静态服务器（assets/www）
│   └── PhotoProvider.java # 手搓的 FileProvider（拍照 content:// 输出，无 AndroidX）
└── assets/www/            # 构建时从 dist 复制
```

- `build-apk.ps1` 里 `javac` 是**逐个列源文件**的，以后再加 `.java` 记得加进那个列表，
  否则会「编译通过但运行时 ClassNotFoundException」。`d8` 是扫 `build\classes` 的，不用改。
- 清单用了 `<queries>`（Android 11+ 才能枚举到相机 App 并给它授权），需要 build-tools ≥ 30；
  本机 build-tools 37 已验证 `aapt2 compile/link` 通过。`<provider>` 不需要 `res/xml/file_paths.xml`。

## 已知限制

- APK 是 debug 签名，适合自用/内测；上架商店需要 release keystore。
## 1.7 变更（2026-12-07，versionCode 9）

**「拍完照后要等好几秒」的正主**：原来 `decodeToJpeg` 用 `decodeDrawable` + `drawable.draw(canvas)`，
而 drawable 是**先把整幅原图解成位图**（12MP ≈ 48MB）再缩放绘制 —— 慢和被系统回收都发生在这一步。

- 改成 **解码期降采样**：`decodeBitmap(source, OnHeaderDecodedListener)` 里从图头算出 2 的幂次 `setTargetSampleSize`，
  解码器直接产出缩好的位图（EXIF 方向仍由 ImageDecoder 处理），不再画第二次。
- 新增 `imageBounds()`：只读图头拿宽高（`decodeDrawable` 是惰性的，不会真的解像素）。
  **长边 > 2048 才转码**，小图一律走原路（不重编码 = 不掉画质）；要转的都落 `.jpg`（字节 / 后缀 / MIME 自洽）。
- 适用范围：相机与相册的图都算，API < 28 没有 ImageDecoder，保持 1.6 的行为不变。
- 任何失败（解不开 / 读不到 / 超 32MB）一律退回原件，**绝不因为转码失败吞掉用户照片**。
- logcat（TAG `DeepSeekWeb`）会留两行硬证据，真机出问题时先来看这两行：
  `image oversize 4000x3000 -> shrink to 2048 edge` 与 `image prepared 4000x3000 -> 2048x1536 (sample 2) 412733B in 806ms`。

代价与取舍：交给 Web 的图长边封顶 **2048**（1.5 之前是原图直接进编辑层）。够视觉模型读文字，
也顺手把「发送时读的 base64」「WebView 解码内存」两笔开销一起削掉。想更清晰就改 `MainActivity.MAX_EDGE`（一个常量）。

校验：`_shots/apk-verify.py` **22/22**；`classes.dex` 里查得到 `imageBounds` / `OnHeaderDecodedListener` /
`MainActivity$1`（匿名回调类）与两条日志字面串，dex 50,468 → **51,628 B**；签名证书与 1.4.1 一致 ⇒ 覆盖安装。
**同样没有真机运行验证**（本机无可运行的 Android 运行时 + 没连设备），只做到 `javac --release 11` 通过 +
dex 内含新符号。**「到底快没快」必须你在真机上看那两行日志的 ms 数。**

## 1.6 变更（2026-12-07，versionCode 8）

真机反馈两个问题，这一版都修：

- **相册选的照片缩略图整块发黑**。根因在壳：`enrichImage` 原来**只看后缀 / MIME** 判断 HEIC
  （`boolean heic = "heic".equals(ext)`）。小米 / 华为 / 荣耀开了「HEIF 高效格式」之后，相册回来的
  `content://…/media/…` 常常没有后缀、`getType()` 还报 `image/jpeg`，于是壳把 **HEIC 字节当 JPG 原样交回**，
  WebView 解不开 → 卡片是黑的、发出去模型也看不见。现在改成**按文件头认**（`looksLikeHeif`：偏移 4 是
  `ftyp`、主品牌属于 HEIF 家族），认出来就走原来的 `decodeToJpeg` 转 JPG。品牌集里**故意不含** `hev1/hvc1`
  （那是 HEVC 视频）与 `avif`（内核本来能解，转 JPG 反而掉画质）。
- Web 侧同时加了兜底（与根因无关）：进缓冲区的每张图都先在本机**试解码 + 必要时重编码**（长边 2560），
  解不开就把卡片标红写「本机打不开」而不是留一块黑，并且发送前拦住。所以**即使壳这条没命中**
  （比如极老的 WebView 连解码都不行），用户看到的也是一句人话，不是一个黑洞。
- **拍照点「确定」后卡好几秒**：编码从点击回调里搬走了 —— 确定 = 立刻关面板 + 卡片立刻出现（先用原件预览）
  + 后台排队重编码（并发 1）+ 完成后换预览；处理期间有「正在处理照片…」，没处理完点发送会提示等待。

校验：`_shots/apk-verify.py` 22/22 通过（`assets/www` 162 条与 dist **逐字节一致**）；`apksigner verify`（V3）通过，
证书 SHA-256 与 1.4.1 / 1.5 **完全一致** ⇒ **覆盖安装即可**；`classes.dex` 里查得到 `looksLikeHeif` / `HEIF_BRANDS`
（证明壳侧补丁真进了包，不是只改了源码）。体积 2,592,031 B（2.47 MB）。

**这条 Java 改动没有真机运行验证**（本机没有可运行的 Android 运行时）：只做到 `javac --release 11` 编译通过 +
dex 内含新方法 + 逻辑静态可查。**需要你在真机上验一次**：开 HEIF 的机型从相册选一张，看缩略图是不是正常了；
logcat 里 `DeepSeekWeb` 若出现 `HEIF detected by magic bytes` 就说明这条命中了。

## 1.5 变更（2026-12-06，versionCode 7）

本包是**把 Web 侧 11-29 之后的全部功能补进 APK**，另加一个新功能：

- **新功能：拍照后裁剪 + 旋转**。拍照回来的照片先进全屏编辑层（顶栏「还原 / 旋转」、可拖动矩形选框、
  底部「确定」）；旋转固定**逆时针 90°**、可连点；取消则丢弃这张。实现在 Web 侧
  （`src/components/chatInput/photoEdit/`），**壳的 Java 一行没改** —— 拍照通道 1.2 起就有。
  相册 / 文件 / 粘贴 / 拖拽**不弹**这个编辑层（只有拍照入口弹）。
- 补齐 1.4.1 之后 Web 侧的四件事：PDF 整页转图（懒加载 pdfjs，包内多约 1.7 MB 未压缩分块）、
  粘贴长文本残留修复、长对话卡顿的五处修复、思考提示钉顶（「正在思考」常驻在最上方可随时折叠）。

**校验做到哪一步**（`_shots/apk-verify.py`，22/22 通过）：

- `assets/www` **162 个条目与 `official-chat-demo/dist` 逐字节一致**（sha256 全等，条目数相等），
  所以「APK 缺的网页版功能」这条不用靠关键字猜。
- 签名证书 SHA-256 与 1.4.1 **完全一致**（同一个 `debug.keystore`）⇒ **可直接覆盖安装，不必先卸载**。
- `apksigner verify` 通过（V3）；`resources.arsc` stored；ZIP 条目无反斜杠；
  懒加载分块 91 个都在包内（含 1.7 MB 的 pdfjs 大件）—— 少一个包内分块，PDF 那条在 APK 里会静默坏。
- 体积 2.47 MB（1.4.1 是 1.96 MB，涨的是 pdfjs 懒加载分块）。

**没验到的**：真机 / 模拟器一次都没跑过（本机没有可运行的 Android 运行时）。裁剪旋转编辑层是用
**桌面 Chromium + 375×667 移动仿真的 CDP 探针**验的（84 条判据全绿：真鼠标拖框与拖把手、真点击旋转、
EXIF Orientation=6 的素材方向闭环、输出像素逐点比对、坏图退回原图、长边 2560 上限）。
**真机触屏手感、各家相机 App 的回图、低端 WebView 的内存表现仍未验证。**

- 没有运行时测试环境（BlueStacks 调试已关闭）；1.3 包只做了结构 / 签名 / 对齐校验
  （`_shots\apk-verify.py` 12/12，v2+v3 签名有效）。
- **导入进度显示还没在真机 / 浏览器 E2E 上跑过**：进度条是 2026-11-24 加进 Web 源码的，当前
  `android\assets\www` 已同步，但**安装包没有重打**（见《项目状态存档.md》第 21 节），
  所以已发布的 1.3 里没有它；真机观感与几百 MB 大包的耗时同样**未验证**（第 22 节）。
- 1.2（壳侧 Java 与 1.3 相同）的拍照 / 多选只做过 `javac` + `d8` + `aapt2 link` 静态校验，**必须真机验证**：
  1. 各家相机 App（小米/华为/三星/Google Camera）是否真把照片写进我们给的 `content://`
     （`adb logcat -s DeepSeekWeb` 看 `captured …` 还是 `no usable photo`）；
  2. 拍照中途把相机 App 划掉 / 系统杀进程，回到应用后网页的附件按钮是否还能再用（不卡死）；
  3. 相册一次选 20+ 张、以及选 HEIC 照片时 Web 侧拿到的文件名和格式是否正确。
- **语音输入 / 朗读已完全删除**：不再显示按钮，也不会调用官方 ASR / TTS，不申请麦克风权限。
- 旧版本（本次改动前）的图片、导入的图片没有转写，切回学校后学校看不懂。
- 端口固定 17890；极少数情况下被别的应用占用会提示启动失败。
