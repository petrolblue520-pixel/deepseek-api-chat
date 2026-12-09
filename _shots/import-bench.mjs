import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { randomFillSync } from 'node:crypto';
const require = createRequire(process.cwd() + '/official-chat-demo/package.json');
const { deflateSync, Inflate } = require('fflate');

const crcTable = Uint32Array.from({ length: 256 }, (_, v) => { let c = v; for (let b = 0; b < 8; b++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); return c >>> 0; });
const inflateThroughput = (z, rawLen, wrapBlob) => {
  let written = 0, crc = 0xffffffff; const pending = []; const parts = [];
  const append = (chunk) => { written += chunk.length; for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]; if (chunk.length) pending.push(chunk); };
  const inflate = new Inflate(append);
  const t0 = performance.now();
  for (let offset = 0; offset < z.length; offset += 262144) {
    const chunk = z.subarray(offset, Math.min(offset + 262144, z.length));
    for (let cursor = 0; cursor < chunk.length; cursor += 8192) {
      const end = Math.min(cursor + 8192, chunk.length);
      inflate.push(chunk.subarray(cursor, end), offset + end === z.length);
      for (const c of pending.splice(0)) parts.push(wrapBlob ? new Blob([c]) : c);
    }
  }
  const ms = performance.now() - t0;
  return { ms, mbps: rawLen / 1048576 / (ms / 1000), ok: written === rawLen, parts };
};

const words = '的 了 是 我 你 他 我们 deepseek 模型 推理 答案 代码 函数 数据 训练 参数 向量 注意力 缓存 索引 并发 沙箱 浏览器 手机 打包 导入 历史 会话 附件 图片 服务 端口 校验'.split(' ');
const rand = (n) => Math.floor(Math.random() * n);
const sentence = () => { let s = ''; const k = 5 + rand(25); for (let i = 0; i < k; i++) s += words[rand(words.length)] + (rand(3) ? '' : '，'); return s; };
const sessions = []; let bytes = 0, i = 0;
while (bytes < 24 * 1024 * 1024) {
  const msgs = [];
  for (let m = 0; m < 120; m++) msgs.push({ role: m % 2 ? 'assistant' : 'user', content: sentence(), timestamp: 1700000000000 + m });
  const s = JSON.stringify({ id: 'sess-' + i, title: sentence(), messages: msgs });
  sessions.push(s); bytes += Buffer.byteLength(s, 'utf8'); i++;
}
const textRaw = Buffer.from(sessions.join('\n'), 'utf8');
const binRaw = Buffer.alloc(24 * 1024 * 1024); randomFillSync(binRaw);

const measure = (label, raw, isText) => {
  const z = deflateSync(raw);
  const ratio = raw.length / z.length;
  const r = inflateThroughput(z, raw.length, true);
  let extra = '';
  if (isText) {
    let t = performance.now(); const text = await0(new Blob(r.parts)); extra = '';
  }
  console.log(label + ': raw=' + (raw.length/1048576).toFixed(1) + 'MB zip=' + (z.length/1048576).toFixed(1) + 'MB 压缩比=' + ratio.toFixed(2) + 'x  解压+CRC+Blob=' + r.ms.toFixed(0) + 'ms = ' + r.mbps.toFixed(1) + ' MB/s(解压后) 字节数对=' + r.ok);
  return { ratio, mbps: r.mbps, parts: r.parts };
};
const await0 = () => null;

const T = measure('对话文本', textRaw, false);
const B = measure('图片类二进制', binRaw, false);

let t0 = performance.now(); for (const s of sessions) JSON.parse(s); const parseMs = performance.now() - t0;
const parseMBps = textRaw.length / 1048576 / (parseMs / 1000);
t0 = performance.now(); const txt = await new Blob(T.parts).text(); const textMs = performance.now() - t0;
const textMBps = textRaw.length / 1048576 / (textMs / 1000);
console.log('JSON.parse=' + parseMBps.toFixed(0) + ' MB/s   Blob->text=' + textMBps.toFixed(0) + ' MB/s  text一致=' + (Buffer.byteLength(txt, 'utf8') === textRaw.length));

const ZIP = 400;
const scen = (name, ratio, mbps, withParse) => {
  const unc = ZIP * ratio;
  const s1 = unc / mbps;
  const s2 = withParse ? unc / textMBps + unc / parseMBps : 0;
  console.log(name + ': 解压后≈' + unc.toFixed(0) + 'MB  解压+CRC=' + s1.toFixed(0) + 's' + (withParse ? '  text=' + (unc/textMBps).toFixed(0) + 's  parse=' + (unc/parseMBps).toFixed(0) + 's' : '') + '  合计≈' + (s1 + s2).toFixed(0) + 's (桌面)');
};
console.log('--- 外推 ' + ZIP + 'MB ZIP（桌面实测吞吐）---');
scen('全对话文本', T.ratio, T.mbps, true);
scen('全图片/附件', B.ratio, B.mbps, false);
scen('一半文本一半图片', (T.ratio + B.ratio) / 2, (T.mbps + B.mbps) / 2, true);