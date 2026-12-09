/**
 * 离线外壳：让「添加到主屏幕」后的应用在没有网络时也能打开界面。
 *
 * 策略是**先网络、后缓存**：在线时每次都取最新文件，绝不会出现改了代码
 * 浏览器还在跑旧版本的情况；只有在请求失败时才回退到上一次成功的副本。
 * 接口请求（DeepSeek 官方、学校网关等）不属于同源静态资源，完全不接管，
 * 断网时和普通网页一样报错，不会拿到过期的模型回复。
 *
 * 只有 https / localhost 这样的安全上下文才会注册本文件（见 src/app/serviceWorker.ts）。
 */

const CACHE = 'deepseek-api-shell-v1'

/** 安装时预置的外壳文件；相对路径，部署到子目录也能用 */
const SHELL = [
  '.',
  'index.html',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 单个文件缺失（比如被换名）不影响整体安装
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined))))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') {
    return
  }
  // 跨域请求（API、字体 CDN 等）交给浏览器自己处理
  if (new URL(request.url).origin !== self.location.origin) {
    return
  }
  // 只缓存页面本身和它引用的静态资源；destination 为空的是 XHR/fetch 接口调用
  const cacheable = request.destination !== ''

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (cacheable && response.ok) {
          const copy = response.clone()
          void caches
            .open(CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => undefined)
        }
        return response
      })
      .catch(async () => {
        const cached = await caches.match(request)
        if (cached) {
          return cached
        }
        // 单页应用：任何导航失败都回退到首页外壳
        if (request.mode === 'navigate') {
          const shell = await caches.match('index.html')
          if (shell) {
            return shell
          }
        }
        return Response.error()
      })
  )
})
