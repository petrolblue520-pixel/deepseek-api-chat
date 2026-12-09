import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 只服务 android/assets/www —— 也就是 1.4 APK 里那份已发布、E2E 全绿的 Web 产物。
// 用途：用户在电脑上测「电脑版」时给一个不会被中途构建污染的固定目标。
const ROOT = resolve(fileURLToPath(import.meta.url), '../../android/assets/www')
const PORT = Number(process.argv[2] || 8123)
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
    const file = join(ROOT, normalize(rel))
    let info = await stat(file).catch(() => null)
    if (!info || info.isDirectory()) {
      const fallback = join(ROOT, 'index.html')
      info = await stat(fallback).catch(() => null)
      if (!info) { res.writeHead(404).end('not found') ; return }
      res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' })
      res.end(await readFile(fallback))
      return
    }
    res.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    })
    res.end(await readFile(file))
    console.log(new Date().toISOString().slice(11, 19), req.method, url.pathname, info.size)
  } catch (error) {
    res.writeHead(500).end(String(error))
  }
})
server.listen(PORT, '127.0.0.1', () => console.log('SERVING SHIPPED 1.4:', ROOT, 'http://127.0.0.1:' + PORT))
