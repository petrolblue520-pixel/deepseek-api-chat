/**
 * 「导入历史对话」进度显示的离线断言（Node 里跑，不碰 IndexedDB / DOM）：
 * 1. percentOf 边界：0、正好 100、超出钳制、分母无效、浮点兜底；
 * 2. 进度回调节流：连喂 300 个碎块只回调有限次，百分比单调不减，100 只在收尾给出；
 * 3. 真实 ZIP 端到端：fflate 造包 → readArchive 边解压边推进 0→100，回调次数远小于块数；
 * 4. 不传回调时 readArchive 行为不变（条目 / 字节与带回调那次完全一致）；
 * 5. 样例包 _shots/import-fixture.zip（存在才跑）：条目数、进度与 schema 校验是否全部通过。
 */
import { existsSync, readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import {
  createProgressReporter,
  percentOf,
  type HistoryImportProgress,
} from '../src/services/chat/history/importProgress.js'
import {
  prepareArchive,
  readArchive,
  skipEntry,
  type ArchiveEntry,
} from '../src/services/chat/history/zipReader.js'
import {
  checkManifest,
  readSessionFile,
  readSessionIndex,
} from '../src/services/chat/history/schema.js'
import { INDEX_PATH, MANIFEST_PATH, parseSessionPath } from '../src/services/chat/history/paths.js'

const assert = (condition: unknown, message: string) => {
  if (!condition) {
    throw new Error('FAIL: ' + message)
  }
  console.log('  ok  ' + message)
}

const eq = (actual: unknown, expected: unknown, message: string) =>
  assert(Object.is(actual, expected), message + '（实测 ' + JSON.stringify(actual) + '）')

// node:fs 由 _test/node-require-shim.ts 补回全局 require 后才能加载（见该文件说明）

/** 确定性伪随机字节：不可压缩，保证解压块数远多于回调上限 */
const noisyBytes = (length: number, seed: number) => {
  const data = new Uint8Array(length)
  let state = seed >>> 0
  for (let index = 0; index < length; index++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    data[index] = (state >>> 16) & 0xff
  }
  return data
}

/** 边读边数：条目顺序、每条的字节数，以及解压出来的块数 */
const drain = async (
  file: File,
  onProgress?: (progress: HistoryImportProgress) => void
): Promise<{ paths: string[]; sizes: number[]; bytes: number[]; blocks: number }> => {
  const result = { paths: [] as string[], sizes: [] as number[], bytes: [] as number[], blocks: 0 }
  for await (const entry of readArchive(file, onProgress)) {
    let bytes = 0
    for await (const chunk of entry.stream) {
      result.blocks += 1
      bytes += chunk.length
    }
    result.paths.push(entry.path)
    result.sizes.push(entry.size)
    result.bytes.push(bytes)
  }
  return result
}

/** 断言全部跑完的 Promise；入口 await 之后再打印「全部通过」 */
export const importProgressChecks = (async () => {
  {
    const entries = Object.fromEntries(
      Array.from({ length: 3000 }, (_, index) => [
        `chat_sessions/${index}-${'a'.repeat(80)}.json`,
        new Uint8Array([1]),
      ])
    )
    const readSizes: number[] = []
    class CountedFile extends File {
      override slice(start?: number, end?: number, contentType?: string): Blob {
        const blob = super.slice(start, end, contentType)
        readSizes.push(blob.size)
        return blob
      }
    }
    const file = new CountedFile([zipSync(entries)], 'deepseek_data-test.zip')
    const archive = await prepareArchive(file)
    eq(archive.entries.length, 3000, '跨块扫描时保留所有目录条目')
    eq(archive.entries.at(-1)?.path, Object.keys(entries).at(-1), '正确读取跨块后的路径')
    assert(readSizes.length < 10, '大目录只触发少量文件读取')
    assert(readSizes.every((size) => size <= 256 * 1024), '目录文件读取保持有界')
  }

  console.log('\n[import-progress 1] percentOf 边界')
  {
    eq(percentOf(0, 100), 0, '一个字节都没解出来 → 0%')
    eq(percentOf(1, 100), 1, '1/100 → 1%')
    eq(percentOf(1, 3), 33, '向下取整：1/3 → 33%')
    eq(percentOf(99, 100), 99, '差最后一字节仍然是 99%')
    eq(percentOf(100, 100), 100, '正好读完 → 100%')
    eq(percentOf(101, 100), 100, '超出分母 → 钳制在 100%')
    eq(percentOf(1e18, 1), 100, '离谱的超出也钳制在 100%')
    eq(percentOf(-1, 100), 0, '负数字节 → 0%')
    eq(percentOf(Number.NaN, 100), 0, 'NaN 字节 → 0%')
    eq(percentOf(0, 0), 100, '空包（没有数据条目）→ 直接算完成')
    eq(percentOf(0, -5), 100, '分母无效 → 直接算完成')
    eq(
      percentOf(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER),
      99,
      '差一点读完的大包（接近安全整数上限）仍是 99%'
    )
  }

  console.log('\n[import-progress 2] 节流：连喂 300 个碎块')
  {
    let clock = 0
    const seen: HistoryImportProgress[] = []
    const reporter = createProgressReporter((progress) => seen.push(progress), { now: () => clock })
    eq(seen.length, 1, '构造时先回调一次，进度条立刻出现')
    eq(seen[0].percent, 0, '第一次就是 0%')
    eq(seen[0].phase, 'extract', '解压途中是 extract 阶段')
    for (let index = 1; index <= 300; index++) {
      clock += 1 // 每块只过 1ms：时间闸门把大部分回调挡在外面
      reporter.report(index, 300)
    }
    assert(seen.length < 20, '300 个碎块只回调有限次（实测 ' + seen.length + ' 次）')
    assert(
      seen.every((progress) => progress.percent <= 99),
      'report 阶段封顶 99%，不会提前显示 100%'
    )
    assert(
      seen.every((progress, index) => index === 0 || progress.percent > seen[index - 1].percent),
      '百分比单调递增，绝不回退也不重复'
    )
    const beforeRewind = seen.length
    reporter.report(120, 300)
    eq(seen.length, beforeRewind, '字节数回退（单调性兜底）不回调')
    const beforeFinish = seen.length
    reporter.finish()
    eq(seen.length, beforeFinish + 1, '整包读完必定回调一次')
    eq(seen[seen.length - 1].percent, 100, '100% 只在整包读完时给出')
    eq(seen[seen.length - 1].phase, 'extract', '100% 仍属于解压阶段')
    reporter.finish()
    eq(seen.length, beforeFinish + 1, 'finish 幂等，不会重复回调')
    reporter.report(300, 300)
    eq(seen.length, beforeFinish + 1, 'finish 之后不再回调')
  }

  console.log('\n[import-progress 2b] 慢包：每次推进都过得去 100ms 闸门')
  {
    let clock = 0
    const seen: HistoryImportProgress[] = []
    const reporter = createProgressReporter((progress) => seen.push(progress), { now: () => clock })
    for (let index = 1; index <= 10; index++) {
      clock += 100
      reporter.report(index, 10)
    }
    eq(seen.length, 11, '初始 0% + 10 次推进都回调了')
    eq(seen[seen.length - 1].percent, 99, 'report 最多到 99%')
    reporter.finish()
    eq(seen[seen.length - 1].percent, 100, 'finish 补齐 100%')
  }

  console.log('\n[import-progress 3] 真实 ZIP 端到端（fflate 造包）')
  const payload = noisyBytes(256 * 1024, 20261124)
  const archive = new File(
    [
      zipSync({
        'a/': new Uint8Array(0),
        'manifest.json': new TextEncoder().encode('{"export_format_version":1}'),
        'chat_sessions/s1.json': payload,
        'chat_sessions/s1_files/img1.png': payload.subarray(0, 1024),
        'chat_sessions/s2.json': payload,
        'chat_sessions/s3.json': payload,
        'chat_sessions/s4.json': payload,
        'chat_session_index.json': new TextEncoder().encode('[]'),
      }),
    ],
    'history.zip',
    { type: 'application/zip' }
  )
  const progresses: HistoryImportProgress[] = []
  const withCallback = await drain(archive, (progress) => progresses.push(progress))
  // 每 8KB 一次 inflate.push，也就是 append（唯一统计字节的地方）的调用上界
  const pushEstimate = withCallback.sizes.reduce(
    (sum, size) => sum + Math.ceil(size / (8 * 1024)),
    0
  )
  assert(withCallback.blocks > 30, '解压块数足够多（实测 ' + withCallback.blocks + ' 块）')
  assert(pushEstimate > 100, '按 8KB 一块估算的块数足够多（' + pushEstimate + ' 块）')
  assert(progresses.length > 1, '进度回调确实发生了（实测 ' + progresses.length + " 次）")
  eq(progresses[0].percent, 0, '第一次回调是 0%')
  eq(progresses[progresses.length - 1].percent, 100, '最后一次回调是 100%')
  assert(
    progresses.every((progress) => progress.percent >= 0 && progress.percent <= 100),
    '百分比始终落在 0..100'
  )
  assert(
    progresses.every(
      (progress, index) => index === 0 || progress.percent >= progresses[index - 1].percent
    ),
    '百分比单调不减'
  )
  assert(
    progresses.every((progress) => progress.phase === 'extract'),
    'zipReader 只报解压阶段'
  )
  assert(
    progresses.length * 20 < pushEstimate,
    '回调次数远小于块数（' + progresses.length + ' 次 / ' + pushEstimate + ' 块）'
  )

  console.log('\n[import-progress 4] 不传回调：行为与原来一致')
  const plain = await drain(archive)
  eq(plain.blocks, withCallback.blocks, '解压块数一致')
  eq(plain.paths.join('|'), withCallback.paths.join('|'), '条目顺序与名字一致')
  eq(plain.paths.includes('a/'), false, '目录条目不产出（与原来一致）')
  assert(
    plain.sizes.every((size, index) => size === withCallback.sizes[index]),
    '每条的解压后大小一致'
  )
  assert(
    plain.bytes.every((bytes, index) => bytes === withCallback.bytes[index]),
    '每条实际解出的字节数一致'
  )
  assert(
    plain.bytes.reduce((sum, bytes) => sum + bytes, 0) ===
      plain.sizes.reduce((sum, size) => sum + size, 0),
    '总共解出的字节数 = 条目声明的大小之和'
  )

  console.log('\n[import-progress 5] 样例包 _shots/import-fixture.zip（存在才跑）')
  const fixturePath = ['../_shots/import-fixture.zip', '_shots/import-fixture.zip'].find((candidate) =>
    existsSync(candidate)
  )
  if (!fixturePath) {
    console.log('  skip 找不到样例包，跳过这条（不影响其他用例）')
  } else {
    const bytes = readFileSync(fixturePath)
    console.log('  样例包 ' + bytes.length + ' 字节')
    const fixture = new File([bytes], 'import-fixture.zip')
    const progresses: HistoryImportProgress[] = []
    let blocks = 0
    const readText = async (entry: ArchiveEntry) => {
      const parts: Uint8Array[] = []
      let length = 0
      for await (const chunk of entry.stream) {
        blocks += 1
        parts.push(chunk)
        length += chunk.length
      }
      const merged = new Uint8Array(length)
      let offset = 0
      for (const part of parts) {
        merged.set(part, offset)
        offset += part.length
      }
      return new TextDecoder().decode(merged)
    }
    let manifest = false
    let index: ReturnType<typeof readSessionIndex> | undefined
    const files = new Set<string>()
    const paths: string[] = []
    for await (const entry of readArchive(fixture, (progress) => progresses.push(progress))) {
      paths.push(entry.path)
      if (entry.path === MANIFEST_PATH) {
        checkManifest(JSON.parse(await readText(entry)))
        manifest = true
        continue
      }
      if (entry.path === INDEX_PATH) {
        index = readSessionIndex(JSON.parse(await readText(entry)))
        continue
      }
      const sessionId = parseSessionPath(entry.path)
      if (sessionId === null) {
        await skipEntry(entry)
        continue
      }
      const session = readSessionFile(JSON.parse(await readText(entry)))
      assert(session.id === sessionId, '会话文件里的 id 与条目名一致：' + sessionId)
      files.add(session.id)
    }
    assert(manifest, 'manifest.json 通过 checkManifest')
    assert(index !== undefined, 'chat_session_index.json 通过 readSessionIndex')
    const listed = new Set((index ?? []).map((item) => item.id))
    assert(files.size > 0, '会话文件都通过 readSessionFile（' + files.size + ' 个）')
    eq(listed.size, files.size, 'index 条数 = 会话文件数')
    assert([...files].every((id) => listed.has(id)), '每个会话文件都被 index 收录')
    assert(paths.length >= files.size + 2, '条目数（实测 ' + paths.length + ' 条）')
    assert(progresses.length > 0, '带回调读取样例包时进度回调发生（' + progresses.length + ' 次）')
    eq(progresses[0].percent, 0, '样例包第一次回调是 0%')
    eq(progresses[progresses.length - 1].percent, 100, '样例包读完后是 100%')
    assert(
      progresses.every(
        (progress, at) => at === 0 || progress.percent >= progresses[at - 1].percent
      ),
      '样例包百分比单调不减'
    )
    assert(
      progresses.length * 20 < blocks,
      '样例包回调次数远小于块数（' + progresses.length + ' 次 / ' + blocks + ' 块）'
    )
  }
})()
