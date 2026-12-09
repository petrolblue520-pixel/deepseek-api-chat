/**
 * 只用于把「抽屉手势阈值」这一份断言打成单文件跑。
 * 放在 _test/ 下，产物落到工作区根的 _shots/gesture-test-out/：
 * 和 rspack.test.config.ts（_test-out/test.js）分开，避免和别的测试流水线抢同一份产物。
 * 跑法：node node_modules/@rspack/cli/bin/rspack.js build -c _test/rspack.gesture.config.ts && node ../_shots/gesture-test-out/gesture.js
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { DefinePlugin } from '@rspack/core'

const root = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  mode: 'development',
  target: 'node',
  // entry 按 cwd（official-chat-demo）解析，不是按本文件所在目录
  entry: './_test/gesture-drawer.test.ts',
  output: {
    path: path.resolve(root, '..', '..', '_shots', 'gesture-test-out'),
    filename: 'gesture.js',
    clean: true,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    rules: [
      {
        test: /.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic' } },
            externalHelpers: true,
          },
          env: { targets: ['node >= 18'] },
        },
        type: 'javascript/auto',
      },
    ],
  },
  plugins: [new DefinePlugin({ __API_ORIGIN__: JSON.stringify('https://api.deepseek.com') })],
  optimization: { minimize: false },
  performance: { hints: false },
})
