import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { createConfig } from './rspack.config'

/**
 * 「单文件网页版」专用构建配置：`node build-single.mjs`（或 `pnpm build:single`）会用它，
 * 产物落在 `dist-single/`，再由 build-single.mjs 把 JS / CSS / 字体全部内联进一个 HTML。
 *
 * 与常规构建（rspack.config.ts）的差别：
 * 1. `publicPath` 置空：单文件里没有带 `src` 的 script，`auto` 会直接抛
 *    「Automatic publicPath is not supported in this browser」；反正所有资源都内联，用不到它；
 * 2. 字体改成 `asset/inline`：单文件不再依赖 `static/media/` 目录；
 * 3. 不拷贝 `public/`（图标、manifest）与 LICENSE：单文件不需要外部资源，
 *    图标由 build-single.mjs 以 data URI 内联进 HTML；
 * 4. KaTeX 样式提到入口静态引入：它是全项目唯一的**异步 CSS chunk**。异步 CSS 在运行时靠
 *    `<link href="static/css/async/xxx.css">` 加载，单文件里没有这个文件，
 *    加载失败会让 `import('katex')` 整条 Promise.all 失败、公式渲染报错。
 *    放进入口后它随主样式一起内联，异步 CSS chunk 也就不存在了（build-single.mjs 会断言这一点）。
 */
const root = path.dirname(fileURLToPath(import.meta.url))
const base = createConfig()
const katexCss = path.resolve(root, 'node_modules/katex/dist/katex.min.css')

/** 把基础配置里的字体规则换成内联（其余规则原样保留） */
const rules = (base.module?.rules ?? []).map((rule) =>
  rule.test instanceof RegExp && rule.test.test('probe.woff2')
    ? { test: /\.(woff2?|ttf)$/, type: 'asset/inline' as const }
    : rule
)

// eslint-disable-next-line import/no-default-export
export default defineConfig({
  ...base,
  output: {
    ...base.output,
    path: path.resolve(root, 'dist-single'),
    publicPath: '',
    clean: true,
  },
  // KaTeX 样式排在应用样式之后引入，保持与「异步加载」时一致的层叠顺序
  entry: { main: ['./src/main.tsx', katexCss] },
  module: { ...base.module, rules },
  plugins: (base.plugins ?? []).filter(
    (plugin) => plugin?.constructor?.name !== 'CopyRspackPlugin'
  ),
})
