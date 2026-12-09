export {}

declare global {
  interface Window {
    /**
     * Android APK 壳注入的保存桥。
     * WebView 里 blob: 下载不可靠，导出历史时代替 <a download> 弹系统保存框。
     * 纯浏览器环境没有这个对象，走原来的下载逻辑。
     */
    AndroidHost?: {
      saveFile?: (name: string, mime: string, base64: string) => void
      toast?: (message: string) => void
      /**
       * 内置查看器的降级出口：把字节交给原生侧写进自家 cache，用自家 PhotoProvider 供出
       * content:// 并授权给能打开这个类型的应用，再 ACTION_VIEW。
       * 纯浏览器里没有这个桥，界面上也不会出现「用其他应用打开」。
       */
      openWith?: (name: string, mime: string, base64: string) => void
    }
    /**
     * 壳侧回抛：MainActivity 把 blob: / data: / content: 这类地址交回内置查看器时调用。
     * 由 components/viewer/viewerState.ts 在模块加载时注册。
     */
    __dsOpenFromShell?: (url: string, name?: string, mime?: string) => void
  }
}
