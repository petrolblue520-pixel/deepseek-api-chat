# chat-demo

基于 DeepSeek API 的静态聊天示例。它复刻了 DeepSeek Chat 的对话体验，并把官方文档里
[构建 Chatbot](https://api-docs.deepseek.com/zh-cn/guides/build_a_chatbot) 提到的能力都接了起来：
联网搜索与边想边搜、阅读链接、文件解析、模型内容安全、会话标题、朗读与语音输入。

> 本仓库是官方 demo 的原样副本，作为**改造底座**保留。
> 多服务商改造版的说明请看 [README-API版.md](./README-API版.md)。

## 运行

```bash
pnpm install
pnpm dev
```

生产构建：

```bash
pnpm build
```

产物在 `dist/`，是纯静态文件，可以直接托管，也可以在 `file://` 下打开。

## 特性

- **联网搜索与深度思考搜索**：声明 `deepseek_web_search` 后由服务端搜索、读页面并给出引用
- **阅读链接**：`deepseek_read_url` 读取用户消息里的链接
- **文件解析**：PDF、Word、PPT 走版面解析，图片走视觉输入
- **思考过程**：折叠展示，含思考用时
- **会话管理**：多会话、分支版本、编辑、重新生成、继续生成
- **本地存储**：会话与附件存在 IndexedDB，API Key 存在 localStorage，不上传
- **导入导出**：支持导入 DeepSeek Chat 导出的历史对话 ZIP
- **渲染**：Markdown、代码高亮、KaTeX 公式、Mermaid 图
- **语音**：朗读回答、语音输入
- **界面**：中文 / 英文，浅色 / 深色，桌面与移动端两套布局

## 配置

API Key 在应用内的设置里填写（`GET /models` 校验后保存）。构建时可指定 API 地址：

```ts
// rspack.config.ts
export default defineConfig(createConfig({ apiOrigin: 'https://api.deepseek.com' }))
```

本地开发如需代理接口，传 `devServer` 配置。

## 结构

```
src/
├── app/            应用外壳、主题、视口
├── components/     UI 组件（base / chatInput / messages / search / session / settings / sider …）
├── i18n/           中英文案
└── services/
    ├── api/        协议类型、SSE 解析、接口调用
    ├── chat/       会话状态、分支、存储、历史导入导出
    ├── markdown/   Markdown / 高亮 / 公式 / 图表
    └── speech/     录音与朗读
```

## 许可

MIT
