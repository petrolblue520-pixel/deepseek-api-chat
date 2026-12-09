/**
 * i18n 键数复核（一次性校验脚本，不属于交付物）。
 * 直接按文本解析 zh.ts / en.ts 的顶层键，避免引 TS 模块：
 * 1. 各自键数；2. 键名集合是否完全一致；3. 顺序是否一致；4. 是否有重复键。
 */
import { readFileSync } from 'node:fs'

const read = (file) => {
  const source = readFileSync(file, 'utf8')
  const keys = []
  const seen = new Map()
  for (const match of source.matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*:/gm)) {
    const key = match[1]
    keys.push(key)
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  return { keys, duplicates: [...seen].filter(([, count]) => count > 1).map(([key]) => key) }
}

const zh = read('official-chat-demo/src/i18n/zh.ts')
const en = read('official-chat-demo/src/i18n/en.ts')

const zhSet = new Set(zh.keys)
const enSet = new Set(en.keys)
const onlyZh = [...zhSet].filter((key) => !enSet.has(key))
const onlyEn = [...enSet].filter((key) => !zhSet.has(key))
const orderMismatch = zh.keys.filter((key, index) => en.keys[index] !== key)

const report = {
  zhCount: zh.keys.length,
  enCount: en.keys.length,
  equalCount: zh.keys.length === en.keys.length,
  onlyZh,
  onlyEn,
  orderMismatchCount: orderMismatch.length,
  orderMismatch: orderMismatch.slice(0, 20),
  zhDuplicates: zh.duplicates,
  enDuplicates: en.duplicates,
  zhFirst: zh.keys[0],
  zhLast: zh.keys.at(-1),
}

console.log(JSON.stringify(report, null, 2))
const ok =
  report.equalCount &&
  orderMismatch.length === 0 &&
  onlyZh.length === 0 &&
  onlyEn.length === 0 &&
  zh.duplicates.length === 0 &&
  en.duplicates.length === 0
console.log(ok ? '\nI18N-OK' : '\nI18N-FAIL')
process.exit(ok ? 0 : 1)
