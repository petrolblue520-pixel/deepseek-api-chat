# 手机端回车修正 · 证据留档（2026-11-18）

本文件不是交付物，只是这一轮改动的原始读数，便于复核。

## 1. 类型检查

```
cd official-chat-demo
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
→ tsc exit=0
```

## 2. 离线断言（287 通过 / 0 失败）

```
node node_modules/@rspack/cli/bin/rspack.js build -c rspack.test.config.ts
node _test-out/test.js
→ ok=287 fail=0 exit=0
```

新增 `_test/composer-keys.test.ts`（22 条）：手机端回车不发送 / 手机端 Shift+回车不发送 /
桌面端回车发送 / 桌面端 Shift+回车、Ctrl+回车不发送 / isComposing 与 keyCode 229 不发送 /
48 种组合穷举（只有「桌面 + 无修饰键 + 非组字 + 回车」为 true）/ canSubmitComposer 手机端按钮仍可发送。

### 2.1 故意改坏（去掉手机端判断）确认会红

把 `src/components/chatInput/composerKeys.ts` 里的 `if (event.isMobile) { return false }` 删掉后：

```
node node_modules/@rspack/cli/bin/rspack.js build -c rspack.test.config.ts
node _test-out/test.js
=== exit=1 ===
ok=175
        throw new Error(`FAIL: ${message}`);
Error: FAIL: 手机端回车不发送（只换行）
    at file:///E:/work111/_________computer/code/deepseek%E6%89%8B%E6%9C%BA%E7%89%88api%E7%89%88/official-chat-demo/_test-out/test.js:9920:3
    at ModuleJob.run (node:internal/modules/run_main:212:5)
```

改回后重新构建再跑：`ok=287 fail=0 exit=0`。

## 3. i18n（未改动）

```
node _shots/i18n-count.mjs
→ { zhCount: 247, enCount: 247, equalCount: true, orderMismatchCount: 0 }  I18N-OK
```

## 4. 生产构建

```
$env:NODE_ENV='production'
node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts
→ build exit=0
dist/static/js/main.eb621b03.js      531859 B   (上一版 main.a97872b8.js 531497 B)
dist/static/css/main.c431437c.css    102370 B   (未变)
dist 合计：158 文件 / 4547439 B
```

## 5. 单文件网页版

```
node build-single.mjs
→ [single] 完成：...\DeepSeek-API-网页版.html   3774895 B（上一版 3774533 B）
```

## 6. 产物里的守卫（bundle 级证据）

从 `official-chat-demo/dist/static/js/main.eb621b03.js` 里抓出来的原文：

```js
// 纯函数（composerKeys.ts）被内联成这两个箭头函数：
nd=e=>!0===e.isComposing||229===e.keyCode,
nf=e=>!("Enter"!==e.key||nd(e))&&!e.isMobile&&!e.shiftKey&&!e.ctrlKey,

// ChatInput composer 的 onKeyDown（手机端 k=true 时 nf 返回 false → 不 preventDefault，浏览器插入换行）：
onKeyDown:e=>{nf({key:e.key,shiftKey:e.shiftKey,ctrlKey:e.ctrlKey,isComposing:e.nativeEvent.isComposing,
                  keyCode:e.nativeEvent.keyCode,isMobile:k})&&(e.preventDefault(),z())}

// UserMessage 编辑框同样调用 nf（isMobile 取 b）：
nf({key:e.key,shiftKey:e.shiftKey,ctrlKey:e.ctrlKey,isComposing:e.nativeEvent.isComposing,
    keyCode:e.nativeEvent.keyCode,isMobile:b})&&(e.preventDefault(),w())
```

## 7. APK 工程同步（不打包）

```
Remove-Item android\assets\www -Recurse -Force; Copy-Item official-chat-demo\dist android\assets\www -Recurse
dist files=158 bytes=4547439
www  files=158 bytes=4547439
only-in-dist=0 only-in-www=0 sha-mismatch=0   → SYNC-OK
android\assets\www\index.html 引用：main.eb621b03.js / main.c431437c.css

android\DeepSeek-API.apk      2010043 B  2026/11/18 0:07:32  4209424F97C3B3A08C67302815AE42377113900C79CBD7F96739062AE9AB423D   (未变)
DeepSeek-API-v1.2.apk         2010043 B  2026/11/18 0:07:32  4209424F97C3B3A08C67302815AE42377113900C79CBD7F96739062AE9AB423D   (未变)
android\build 是否存在：False（未打包）
```

## 8. 浏览器 E2E：本会话跑不了（沙箱）

`node _shots/mobile-enter-check.mjs` 在本机（workspace-write 沙箱）停在起浏览器这一步：

```
exit=1
{
  "ok": false,
  "error": "调试端口 9231 未就绪：Edge 没起来（沙箱不允许创建命名管道时会走到这里，见 edgeStderr）",
  "checks": [],
  "edgeStderr": [
    "[1118/210901.900:FATAL:mojo\\public\\cpp\\platform\\platform_channel.cc:187] Check failed: . : 拒绝访问。 (0x5)",
    "..."
  ]
}
```

脚本本身已通过 `node --check`（含内联的页面注入脚本），静态服务部分实测可用（脚本自起 `node serve.mjs 8099`）。
请在能起 Edge 的会话里（`danger-full-access`）跑：

```powershell
cd E:\work111\_________computer\code\deepseek手机版api版
node _shots/mobile-enter-check.mjs      # 期望 RESULT ok  PASS 17 / FAIL 0
```

红绿复核：删掉 `composerKeys.ts` 里的 `if (event.isMobile) { return false }` →
`node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts`（E2E 打的是 dist，必须重建）→
再跑脚本应看到 `RESULT fail` 与「手机端回车没有发送」的 FAIL；改回重建即恢复绿。
## 9. ⚠️ 收尾时工作区里有并行改动

同一时间还有另一路改动在改这棵树（侧栏手势：`src/components/sider/swipeGesture.ts`、`useSwipeDrawer.ts`、
`Sider.module.css`、`_test/gesture-drawer.test.ts`、`_shots/gesture-check.mjs`），所以 `dist` 的文件名会跟着变：

| 时点 | 生产 JS | 生产 CSS | dist | 单文件 | 离线断言 |
| --- | --- | --- | --- | --- | --- |
| 20:59 / 21:12（只含手机端回车这一处改动） | `main.eb621b03.js` 531,859 B | `main.c431437c.css` 102,370 B | 158 文件 / 4,547,439 B | 3,774,895 B | 287 |
| 21:15（合并了并行的手势改动） | `main.216ec523.js` 533,791 B | `main.93aae5ab.css` 102,527 B | 158 文件 / 4,549,528 B | 3,776,984 B | 339（其中手势用例 52 条） |

21:15 收尾时 `android\assets\www` 已与那份 `dist` 逐文件 SHA-256 对齐（158 文件 / 4,549,528 B，
`index.html` 引用 `main.216ec523.js`）；压缩产物里手机端守卫仍在：

```js
nf=e=>!("Enter"!==e.key||nd(e))&&!e.isMobile&&!e.shiftKey&&!e.ctrlKey
nf({key:e.key,shiftKey:e.shiftKey,ctrlKey:e.ctrlKey,isComposing:e.nativeEvent.isComposing,keyCode:e.nativeEvent.keyCode,isMobile:k})&&(e.preventDefault(),z())
```

（`nd=e=>!0===e.isComposing||229===e.keyCode`；`229===e.keyCode` 与 `!e.isMobile` 在 21:15 版产物里都已核对存在。）

