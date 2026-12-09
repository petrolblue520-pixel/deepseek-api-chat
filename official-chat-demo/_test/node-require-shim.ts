/**
 * 测试产物以 ESM（package.json 是 type: module，产物是 .js）运行，而 rspack 给 Node
 * 内置模块发出的外部桩是 `module.exports = require("...")`：ESM 里没有全局 require，
 * 于是 import 到「内部 import 'module'」的 fflate（zipReader 依赖它）时加载即 ReferenceError。
 *
 * 这里用 Node 22.3+ 的 process.getBuiltinModule('node:module') 造一个 require 放回全局，
 * 让那些外部桩能正常解析。只影响打包后的自测产物，不碰任何被测代码。
 * 必须在入口文件的**第一条 import**，保证它先于 fflate 执行。
 */
const getBuiltinModule = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
  .getBuiltinModule

if (
  typeof getBuiltinModule === 'function' &&
  typeof (globalThis as { require?: unknown }).require !== 'function'
) {
  const nodeModule = getBuiltinModule.call(process, 'node:module') as {
    createRequire: (filename: string) => unknown
  }
  ;(globalThis as { require?: unknown }).require = nodeModule.createRequire(
    process.argv[1] ?? process.cwd() + '/'
  )
}
