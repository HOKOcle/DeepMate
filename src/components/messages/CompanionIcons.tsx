/**
 * 陪伴层消息用到的图标：沿用上游 16px、currentColor 填充的写法。
 * 记住 / 忘掉两个动作在上游图标集里没有对应项，这里按同样的线宽与视觉重量补上。
 */

export const IconRememberFill16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M4.4 1.6h7.2a1 1 0 0 1 1 1v11.32a.6.6 0 0 1-.93.5L8 11.73l-3.67 2.69a.6.6 0 0 1-.93-.5V2.6a1 1 0 0 1 1-1Z"
      fill="currentColor"
    />
  </svg>
)

export const IconForgetOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2Zm0 1.6a5.2 5.2 0 1 1 0 10.4 5.2 5.2 0 0 1 0-10.4Zm-3 4.45h6v1.6H5v-1.6Z"
      fill="currentColor"
    />
  </svg>
)

export const IconUsageOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2.4 13.4h2.3V8.9H2.4v4.5Zm4.45 0h2.3V2.6h-2.3v10.8Zm4.45 0h2.3V6.2h-2.3v7.2Z"
      fill="currentColor"
    />
  </svg>
)
