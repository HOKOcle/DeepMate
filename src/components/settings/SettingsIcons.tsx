/**
 * 设置页专用线性图标（20px，stroke 取 currentColor）：
 * 上游 `base/icons.tsx` 是 16px 的填充字形，分组卡片里需要统一 20px 线性图标，
 * 这里按同一套视觉语言补一组，不改动 base 目录。
 */
import type { ReactNode } from 'react'

const LineIcon = ({ size = 20, children }: { size?: number; children: ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.7}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
)

export const IconArrowLeft20 = () => (
  <LineIcon>
    <path d="M19 12H5" />
    <path d="M11 6l-6 6 6 6" />
  </LineIcon>
)

export const IconInfo20 = () => (
  <LineIcon>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M12 11v5.2" />
    <path d="M12 7.9v.4" />
  </LineIcon>
)

export const IconKey20 = () => (
  <LineIcon>
    <circle cx="8" cy="15.5" r="3.6" />
    <path d="M10.6 13L20 3.6" />
    <path d="M16.1 7.5l2.4 2.4" />
    <path d="M13.4 10.2l2.4 2.4" />
  </LineIcon>
)

export const IconWallet20 = () => (
  <LineIcon>
    <rect x="3" y="6" width="18" height="13" rx="3" />
    <path d="M3 10.5h18" />
    <path d="M16.5 15h1.8" />
  </LineIcon>
)

export const IconShield20 = () => (
  <LineIcon>
    <path d="M12 3l7 2.8v5.4c0 4.2-2.9 7.3-7 8.8-4.1-1.5-7-4.6-7-8.8V5.8z" />
    <path d="M9 12l2.1 2.1L15 10" />
  </LineIcon>
)

export const IconLock20 = () => (
  <LineIcon>
    <rect x="5" y="10" width="14" height="11" rx="3" />
    <path d="M8 10V7.2a4 4 0 018 0V10" />
    <path d="M12 14.2v2.4" />
  </LineIcon>
)

export const IconTrash20 = () => (
  <LineIcon>
    <path d="M4 7h16" />
    <path d="M9 7V4.9A1.9 1.9 0 0110.9 3h2.2A1.9 1.9 0 0115 4.9V7" />
    <path d="M6.6 7l.8 12.1a2 2 0 002 1.9h5.2a2 2 0 002-1.9L17.4 7" />
    <path d="M10 11v6" />
    <path d="M14 11v6" />
  </LineIcon>
)

export const IconPalette20 = () => (
  <LineIcon>
    <path d="M12 21a9 9 0 110-18c5 0 9 3.6 9 7.6 0 2.4-2 4.4-4.4 4.4h-1.8a2 2 0 00-2 2v.6A3.4 3.4 0 0112 21z" />
    <path d="M7.6 10.2v.1" />
    <path d="M11 7.4v.1" />
    <path d="M15.4 9.2v.1" />
  </LineIcon>
)

export const IconSliders20 = () => (
  <LineIcon>
    <path d="M4 7h5" />
    <path d="M13 7h7" />
    <path d="M4 12h10" />
    <path d="M18 12h2" />
    <path d="M4 17h3" />
    <path d="M11 17h9" />
    <circle cx="11" cy="7" r="2" />
    <circle cx="16" cy="12" r="2" />
    <circle cx="9" cy="17" r="2" />
  </LineIcon>
)

export const IconTextSize20 = () => (
  <LineIcon>
    <path d="M4 18.5l4.6-13L13.2 18.5" />
    <path d="M6 14h5.2" />
    <path d="M18.6 6.5v11" />
    <path d="M15.8 9.3l2.8-2.8 2.8 2.8" />
    <path d="M15.8 14.7l2.8 2.8 2.8-2.8" />
  </LineIcon>
)

export const IconGlobe20 = () => (
  <LineIcon>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M3.6 12h16.8" />
    <path d="M12 3.4c2.4 2.4 3.6 5.4 3.6 8.6S14.4 18.2 12 20.6C9.6 18.2 8.4 15.2 8.4 12S9.6 5.8 12 3.4z" />
  </LineIcon>
)

export const IconMic20 = () => (
  <LineIcon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.6 11.4a6.4 6.4 0 0012.8 0" />
    <path d="M12 17.8V21" />
    <path d="M9 21h6" />
  </LineIcon>
)

export const IconMapPin20 = () => (
  <LineIcon>
    <path d="M12 21s6.8-6 6.8-10.8A6.8 6.8 0 105.2 10.2C5.2 15 12 21 12 21z" />
    <circle cx="12" cy="10" r="2.6" />
  </LineIcon>
)

export const IconMotion20 = () => (
  <LineIcon>
    <path d="M3 8h10.2a3 3 0 100-6" />
    <path d="M3 12h13.6a3.2 3.2 0 110 6.4" />
    <path d="M3 16.4h7.4" />
  </LineIcon>
)

export const IconSparkles20 = () => (
  <LineIcon>
    <path d="M11 3.4l1.8 4.7 4.7 1.8-4.7 1.8L11 16.4l-1.8-4.7-4.7-1.8 4.7-1.8z" />
    <path d="M18.4 14.6l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
  </LineIcon>
)

export const IconUser20 = () => (
  <LineIcon>
    <circle cx="12" cy="8" r="3.7" />
    <path d="M5 20.4c0-3.6 3.1-6 7-6s7 2.4 7 6" />
  </LineIcon>
)

export const IconLayers20 = () => (
  <LineIcon>
    <path d="M12 3l9 4.8-9 4.8-9-4.8z" />
    <path d="M3 12.4l9 4.8 9-4.8" />
    <path d="M3 16.9l9 4.8 9-4.8" />
  </LineIcon>
)

export const IconDatabase20 = () => (
  <LineIcon>
    <ellipse cx="12" cy="5.8" rx="7.4" ry="2.9" />
    <path d="M4.6 5.8v12.4c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9V5.8" />
    <path d="M4.6 12c0 1.6 3.3 2.9 7.4 2.9s7.4-1.3 7.4-2.9" />
  </LineIcon>
)

export const IconFolder20 = () => (
  <LineIcon>
    <path d="M3 7.6A2.6 2.6 0 015.6 5h3c.7 0 1.3.3 1.8.8l1.1 1.2h7A2.6 2.6 0 0121 9.6v7.8a2.6 2.6 0 01-2.6 2.6H5.6A2.6 2.6 0 013 17.4z" />
  </LineIcon>
)

export const IconDownload20 = () => (
  <LineIcon>
    <path d="M12 3v11.4" />
    <path d="M7.4 10.2L12 14.8l4.6-4.6" />
    <path d="M4 17v2.4A1.6 1.6 0 005.6 21h12.8a1.6 1.6 0 001.6-1.6V17" />
  </LineIcon>
)

export const IconUpload20 = () => (
  <LineIcon>
    <path d="M12 15V3.6" />
    <path d="M7.4 8.4L12 3.8l4.6 4.6" />
    <path d="M4 17v2.4A1.6 1.6 0 005.6 21h12.8a1.6 1.6 0 001.6-1.6V17" />
  </LineIcon>
)

export const IconHistory20 = () => (
  <LineIcon>
    <path d="M4.2 12a7.8 7.8 0 117.8 7.8c-2.4 0-4.6-1.1-6-2.8" />
    <path d="M3.2 4.6v4.6h4.6" />
    <path d="M12 8v4.6l3.1 1.9" />
  </LineIcon>
)

export const IconClock20 = () => (
  <LineIcon>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M12 7v5.3l3.4 2" />
  </LineIcon>
)

export const IconActivity20 = () => (
  <LineIcon>
    <path d="M3 12h3.6l2.5-6.2 4.6 12.4 2.5-6.2H21" />
  </LineIcon>
)

export const IconHeart20 = () => (
  <LineIcon>
    <path d="M12 20.4S3.6 15 3.6 9.4A4.7 4.7 0 0112 6.1a4.7 4.7 0 018.4 3.3c0 5.6-8.4 11-8.4 11z" />
  </LineIcon>
)

export const IconBook20 = () => (
  <LineIcon>
    <path d="M4.2 5.6A2.6 2.6 0 016.8 3H20v14.4H6.8a2.6 2.6 0 00-2.6 2.6z" />
    <path d="M4.2 20A2.6 2.6 0 016.8 17.4H20" />
  </LineIcon>
)

export const IconTag20 = () => (
  <LineIcon>
    <path d="M20 12.2L12.2 20 4 11.8V4h7.8z" />
    <circle cx="8.6" cy="8.5" r="1.3" />
  </LineIcon>
)

export const IconMonitor20 = () => (
  <LineIcon>
    <rect x="3" y="4.2" width="18" height="12" rx="2.6" />
    <path d="M9 20h6" />
    <path d="M12 16.2V20" />
  </LineIcon>
)

export const IconSun20 = () => (
  <LineIcon>
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 2.6v2.2" />
    <path d="M12 19.2v2.2" />
    <path d="M2.6 12h2.2" />
    <path d="M19.2 12h2.2" />
    <path d="M5.4 5.4l1.6 1.6" />
    <path d="M17 17l1.6 1.6" />
    <path d="M5.4 18.6L7 17" />
    <path d="M17 7l1.6-1.6" />
  </LineIcon>
)

export const IconMoon20 = () => (
  <LineIcon>
    <path d="M20 14.4A8.4 8.4 0 019.6 4 8.4 8.4 0 1020 14.4z" />
  </LineIcon>
)

export const IconChevronRight16 = () => (
  <LineIcon size={16}>
    <path d="M9.4 5.2l6.8 6.8-6.8 6.8" />
  </LineIcon>
)

export const IconCheck16 = () => (
  <LineIcon size={16}>
    <path d="M4.6 12.4l5 5 9.8-10.4" />
  </LineIcon>
)
