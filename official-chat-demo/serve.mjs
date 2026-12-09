/**
 * 手机访问用的本地静态服务器。
 *
 * 用法：node serve.mjs [端口]
 * 默认 8080；启动后打印局域网地址，手机连同一个 Wi-Fi 直接打开即可。
 *
 * 说明：浏览器只允许在「安全上下文」里调用麦克风等能力，
 * 局域网 http:// 访问时语音输入会被浏览器禁用（朗读不受影响）。
 * 需要语音输入就用 localhost，或给这个服务套一层 HTTPS。
 */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const port = Number(process.argv[2] ?? 8080)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

const resolveTarget = (urlPath) => {
  const decoded = decodeURIComponent(urlPath.split('?')[0])
  const target = path.join(root, decoded)
  // 不允许跳出 dist 目录
  if (target !== root && !target.startsWith(root + path.sep)) {
    return null
  }
  return target
}

const server = createServer(async (req, res) => {
  try {
    let target = resolveTarget(req.url ?? '/')
    if (!target) {
      res.writeHead(403).end('forbidden')
      return
    }
    let info = await stat(target).catch(() => null)
    if (info?.isDirectory()) {
      target = path.join(target, 'index.html')
      info = await stat(target).catch(() => null)
    }
    // 单页应用：未知路径回落到 index.html
    if (!info) {
      target = path.join(root, 'index.html')
      info = await stat(target).catch(() => null)
    }
    if (!info) {
      res.writeHead(404).end('not found')
      return
    }
    const body = await readFile(target)
    // 入口 HTML、Service Worker 与 manifest 不能长缓存，否则更新发布不出去；
    // 其余静态资源名里带内容哈希，可以放心长期缓存
    const noCache = ['index.html', 'sw.js', 'manifest.webmanifest'].includes(path.basename(target))
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=31536000',
    })
    res.end(body)
  } catch (error) {
    res.writeHead(500).end(String(error))
  }
})

/** 列出所有可用的 IPv4 地址，并标出大概率是虚拟网卡的项 */
const candidates = () =>
  Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((item) => item.family === 'IPv4' && !item.internal)
      .map((item) => ({
        name,
        address: item.address,
        // WSL / Hyper-V / VPN 的地址给手机用不了，标注出来省得试错
        virtual: /WSL|Hyper-V|vEthernet|VirtualBox|VMware|Tailscale|ZeroTier|Loopback|docker/i.test(
          name
        ),
      }))
  )

server.listen(port, '0.0.0.0', () => {
  console.log(`\n  DeepSeek API 版已启动\n`)
  console.log(`  本机：    http://localhost:${port}`)
  const list = candidates()
  const real = list.filter((item) => !item.virtual)
  const virt = list.filter((item) => item.virtual)
  if (real.length > 0) {
    console.log(`\n  手机访问（挑一个和你手机同网段的）：`)
    for (const item of real) {
      console.log(`    http://${item.address}:${port}    [${item.name}]`)
    }
  }
  if (virt.length > 0) {
    console.log(`\n  以下地址大概率是虚拟网卡，手机连不上，仅供参考：`)
    for (const item of virt) {
      console.log(`    http://${item.address}:${port}    [${item.name}]`)
    }
  }
  console.log(`\n  手机与电脑连同一个 Wi-Fi 后打开上面的地址；`)
  console.log(`  在浏览器菜单里选「添加到主屏幕」即可当 App 使用。`)
  console.log(`  提示：局域网 http 下浏览器不提供「安装」入口，也不允许录音；`)
  console.log(`        要完整 PWA 体验请用 https 或 localhost。\n`)
})
