/**
 * 只用于把 _test 目录下的自测脚本打成单文件，方便在 Node 里直接跑。
 * 与打包应用的 rspack.config.ts 无关。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { DefinePlugin } from '@rspack/core'

const root = path.dirname(fileURLToPath(import.meta.url))
const targets = ['node >= 18']

export default defineConfig({
  mode: 'development',
  target: 'node',
  entry: './_test/openai-adapter.test.ts',
  output: {
    path: path.resolve(root, '_test-out'),
    filename: 'test.js',
    clean: true,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // 自测产物跑在 Node 里：不让 rspack 处理「new Worker(new URL(...))」与「new URL(..., import.meta.url)」。
    // 否则它会为 worker 发出 `__webpack_require__.b = require("url").pathToFileURL(__filename)` 这条
    // **顶层就执行**的运行时代码，而产物是按 ESM 加载的（package.json 有 type: module），
    // 那时全局 require 还没被 _test/node-require-shim.ts 补上，整个自测包连加载都过不去。
    // 关掉后源码里的 Worker 分支在 Node 里自然走「没有 Worker」的退回路径（正是断言要覆盖的路径）。
    parser: { javascript: { worker: false, url: false } },
    rules: [
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic' } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
    ],
  },
  // 源码里的构建期常量在自测包里也要给值，否则 import api/client.ts 会 ReferenceError
  plugins: [new DefinePlugin({ __API_ORIGIN__: JSON.stringify('https://api.deepseek.com') })],
  // 测试脚本要直接看到自己打印的结果
  optimization: { minimize: false },
  performance: { hints: false },
})
