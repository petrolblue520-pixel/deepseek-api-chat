/**
 * 注册离线外壳（public/sw.js）。
 *
 * 只在正式构建 + 安全上下文里注册：
 * - `rspack serve` 的开发服务器不注册，免得调试时被缓存住旧代码；
 * - 局域网 http://192.168.x.x 与 file:// 打开时浏览器不提供 Service Worker，
 *   直接跳过，功能完全不受影响（只是没有离线能力）。
 */
export const registerServiceWorker = () => {
  if (__DEV__ || !('serviceWorker' in navigator) || !window.isSecureContext) {
    return
  }
  // 等首屏渲染完再注册，不占用关键路径
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('sw.js').catch(() => {
      // 注册失败只是没有离线能力，不影响正常使用
    })
  })
}
