/**
 * 读测试包跑出来的日志（PowerShell 的 > 重定向是 UTF-16LE，所以先探编码），
 * 打印 ok / not ok / FAIL 的条数与失败附近的行。改完代码自查用。
 *   node _shots/tally-test-log.mjs [日志路径]
 */
import fs from 'node:fs'

const file = process.argv[2] || '_shots/crop-test-run.log'
const buf = fs.readFileSync(file)
const text = (buf.includes(0) ? buf.toString('utf16le') : buf.toString('utf8')).replace(/^/, '')
const lines = text.split(/\r?\n/)
const okLines = lines.filter((line) => line.trimStart().startsWith('ok '))
console.log('ok 条数:', okLines.length)
console.log('not ok 条数:', lines.filter((line) => line.includes('not ok')).length)
console.log('FAIL 条数:', lines.filter((line) => line.includes('FAIL')).length)
const failAt = lines.findIndex((line) => line.includes('FAIL'))
if (failAt >= 0) {
  console.log('--- 失败附近 ---')
  console.log(lines.slice(Math.max(0, failAt - 6), failAt + 6).join('\n'))
}
for (const marker of ['[picked-image] ①', '[photo-edit] ⑨', '[photo-edit] ⑩', '[photo-edit] ⑪']) {
  const at = lines.findIndex((line) => line.includes(marker))
  const okIn = at < 0 ? 0 : lines.slice(at, at + 220).filter((line) => line.trimStart().startsWith('ok ')).length
  console.log(marker, '起于行', at + 1, '该段 ok:', okIn)
}
const keys = lines.find((line) => line.includes('zh 与 en 的键数相等'))
if (keys) {
  console.log('i18n 键数:', keys.trim())
}

