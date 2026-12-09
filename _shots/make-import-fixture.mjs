import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire(process.cwd() + '/official-chat-demo/package.json');
const { zipSync } = require('fflate');

const words = '的 了 是 我 你 他 我们 deepseek 模型 推理 答案 代码 函数 数据 训练 参数 向量 注意力 缓存 索引 并发 沙箱 浏览器 手机 打包 导入 历史 会话 附件 图片 服务 端口 校验 进度'.split(' ');
const rand = (n) => Math.floor(Math.random() * n);
const para = (n) => { const out = []; for (let i = 0; i < n; i++) out.push(words[rand(words.length)]); return out.join(''); };
const T = (base) => new Date(base).toISOString();

const SESSIONS = 30;
const PER_MSG = 22000;   // 每条消息正文约 22k 字符（中文≈66KB UTF-8）
const MSGS = 30;
const entries = {};
const index = [];
const base = Date.UTC(2026, 10, 19, 1, 0, 0);

for (let s = 0; s < SESSIONS; s++) {
  const id = 'sess-' + s;
  const messages = [];
  for (let m = 0; m < MSGS; m++) {
    const role = m % 2 === 0 ? 'USER' : 'ASSISTANT';
    const content = '消息' + m + '：' + para(PER_MSG);
    const fragments = role === 'USER' ? [{ type: 'REQUEST', content }] : [{ type: 'RESPONSE', content }];
    messages.push({ id: m, parent_id: m === 0 ? null : m - 1, role, status: 'FINISHED', thinking_enabled: false, search_enabled: false, accumulated_token_usage: m * 100, inserted_at: T(base + m * 1000), fragments });
  }
  entries['chat_sessions/' + id + '.json'] = new TextEncoder().encode(JSON.stringify({ id, title: '导入进度样例 ' + s, pinned: false, current_message_id: MSGS - 1, inserted_at: T(base), updated_at: T(base + MSGS * 1000), messages }));
  index.push({ id, title: '导入进度样例 ' + s, pinned: false, message_count: MSGS, inserted_at: T(base), updated_at: T(base + MSGS * 1000) });
}

// 两张 1x1 PNG（合法头部即可，导入只嗅探前 16 字节）
const png = Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0x0d,0x49,0x48,0x44,0x52,0,0,0,1,0,0,0,1,8,6,0,0,0,0x1f,0x15,0xc4,0x89]);
const fileEntries = [];
for (let k = 0; k < 2; k++) {
  const fid = 'file-' + k;
  const path = 'chat_sessions/sess-0_files/' + fid + '_shot' + k + '.png';
  entries[path] = png;
  fileEntries.push({ id: fid, file_name: 'shot' + k + '.png', file_size: png.length, token_usage: null, inserted_at: T(base), export_path: path, is_image: true, width: 1, height: 1 });
}
// 把 FILE 片段挂到 sess-0 的第一条 USER 消息尾部
const s0 = JSON.parse(new TextDecoder().decode(entries['chat_sessions/sess-0.json']));
s0.messages[0].fragments.push({ type: 'FILE', files: fileEntries });
entries['chat_sessions/sess-0.json'] = new TextEncoder().encode(JSON.stringify(s0));

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const ordered = {};
ordered['manifest.json'] = encode({ export_format_version: 3 });
// 顺序必须是 manifest → 会话 JSON → index → 图片（index 之前出现的图片只认当前会话目录）
for (const key of Object.keys(entries)) if (key.startsWith('chat_sessions/') && key.endsWith('.json')) ordered[key] = entries[key];
ordered['chat_session_index.json'] = encode(index);
for (const key of Object.keys(entries)) if (!(key.startsWith('chat_sessions/') && key.endsWith('.json'))) ordered[key] = entries[key];

const total = Object.values(ordered).reduce((sum, v) => sum + v.length, 0);
const zip = zipSync(ordered, { level: 6 });
writeFileSync('_shots/import-fixture.zip', zip);
console.log('条目数=' + Object.keys(ordered).length + '  解压后总字节=' + total + ' (' + (total/1048576).toFixed(1) + ' MB)');
console.log('zip 大小=' + zip.length + ' (' + (zip.length/1048576).toFixed(1) + ' MB)  压缩比=' + (total/zip.length).toFixed(2) + 'x');
console.log('首个条目=' + Object.keys(ordered)[0] + '  末个条目=' + Object.keys(ordered).at(-1));