/**
 * 裁剪编辑器专用的两个图标：还原（回到整幅）与旋转（每次逆时针 90°）。
 * 和 attachPanel/panelIcons.tsx 一样单独放着，不动 base/icons.tsx。
 */

/** 旋转：四分之三圆弧 + 箭头指向**逆时针**方向（箭头在左上，朝左下走） */
export const IconPhotoEditRotate20 = () => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M13 4.8A6 6 0 1 1 7 4.8"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <path d="M4.4 6.3 8 6.5 6 3Z" fill="currentColor" />
  </svg>
)

/** 还原：四个裁剪角标 + 中间一个实心小块，读作「回到整幅」 */
export const IconPhotoEditReset20 = () => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M3 7.2V4.9A1.9 1.9 0 0 1 4.9 3H7.2"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <path
      d="M17 7.2V4.9A1.9 1.9 0 0 0 15.1 3H12.8"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <path
      d="M3 12.8v2.3A1.9 1.9 0 0 0 4.9 17H7.2"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <path
      d="M17 12.8v2.3a1.9 1.9 0 0 1-1.9 1.9H12.8"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <rect x="7.6" y="7.6" width="4.8" height="4.8" rx="1.2" fill="currentColor" />
  </svg>
)
