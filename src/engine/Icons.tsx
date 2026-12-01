import type { ReactNode } from 'react';
import type { Section } from './types';

const P = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true } as const;

export const IconPractice = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 8 1 1 2-2M13 8h4M7 13h3M13 13h4M7 17h3M13 17h4"/>
  </svg>
);

export const IconChallenge = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14.5 6.5 17 9l4-4a6 6 0 0 1-7.8 7.8L5.5 20.5a2.1 2.1 0 0 1-3-3l7.7-7.7A6 6 0 0 1 18 2z" />
  </svg>
);

export const IconPlay = () => (
  <svg {...P}>
    <path d="M8 5v14l11-7z" />
  </svg>
);
export const IconPause = () => (
  <svg {...P}>
    <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
  </svg>
);
export const IconNext = () => (
  <svg {...P}>
    <path d="M6 5v14l9-7zM16 5h2v14h-2z" />
  </svg>
);
export const IconPrev = () => (
  <svg {...P}>
    <path d="M18 5v14l-9-7zM6 5h2v14H6z" />
  </svg>
);
export const IconReset = () => (
  <svg {...P}>
    <path d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z" />
  </svg>
);
export const IconEnd = () => (
  <svg {...P}>
    <path d="M5 5v14l7-7zM12 5v14l7-7z" />
  </svg>
);

/* ---------- Icon nét (stroke), dùng cho khung app ---------- */
function S({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export const IconSun = () => (
  <S>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </S>
);
export const IconMoon = () => (
  <S>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </S>
);
export const IconMenu = () => (
  <S>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </S>
);
export const IconHome = () => (
  <S>
    <path d="M4 11 12 4l8 7" />
    <path d="M6 9.5V20h12V9.5" />
    <path d="M10 20v-5h4v5" />
  </S>
);
export const IconRoute = () => (
  <S>
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="5" r="2" />
    <path d="M8 19h8.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H16" />
  </S>
);
export const IconGrid = () => (
  <S>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </S>
);
export const IconSearch = ({ size }: { size?: number }) => (
  <S size={size}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4-4" />
  </S>
);
export const IconChevron = () => (
  <S size={14}>
    <path d="m6 9 6 6 6-6" />
  </S>
);
export const IconArrow = () => (
  <S size={16}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </S>
);
export const IconSidebar = () => (
  <S>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M9.5 4.5v15" />
  </S>
);
export const IconCode = () => (
  <S size={16}>
    <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />
  </S>
);
export const IconSliders = () => (
  <S size={16}>
    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
  </S>
);
export const IconList = () => (
  <S size={16}>
    <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
  </S>
);
export const IconInfo = () => (
  <S size={16}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </S>
);
export const IconBook = () => (
  <S size={16}>
    <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z" />
  </S>
);
export const IconCheck = () => (
  <S size={16}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </S>
);
export const IconPlayLine = () => (
  <S size={16}>
    <path d="M8 5.5v13l10-6.5z" />
  </S>
);
export const IconSparkle = () => (
  <S size={16}>
    <path d="M12 4v4M12 16v4M4 12h4M16 12h4M7 7l1.8 1.8M15.2 15.2 17 17M17 7l-1.8 1.8M8.8 15.2 7 17" />
  </S>
);
/** Logo CodeTrace: cùng hình với public/favicon.svg, màu theo theme (nền = --accent, nét = --bg). */
export const IconLogo = () => (
  <svg className="logo-mark" width="26" height="26" viewBox="0 0 64 64" aria-hidden>
    <rect width="64" height="64" rx="15" className="logo-bg" />
    <path d="M12 43 23 25 34 40 47 22" fill="none" className="logo-fg-stroke" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="47" cy="22" r="7" className="logo-fg" />
    <circle cx="47" cy="22" r="2.8" className="logo-bg" />
  </svg>
);

/** Icon riêng cho từng chủ đề (dùng ở rail, menu Chủ đề, thẻ). */
export function CourseIcon({ sec, size = 18 }: { sec: Section; size?: number }) {
  switch (sec) {
    case 'applied':
      return (
        <S size={size}>
          <rect x="4" y="5" width="16" height="16" rx="2" />
          <path d="M9 5V3h6v2M8 10l1.5 1.5L12 9M8 16l1.5 1.5L12 15M14 11h3M14 17h3" />
        </S>
      );
    case 'net':
      return (
        <S size={size}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.5 12h17M12 3.5c2.6 2.4 3.6 5.2 3.6 8.5s-1 6.1-3.6 8.5c-2.6-2.4-3.6-5.2-3.6-8.5s1-6.1 3.6-8.5z" />
        </S>
      );
    case 'os':
      return (
        <S size={size}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <path d="m7.5 10 3 2.5-3 2.5M12.5 15.5h4" />
        </S>
      );
    case 'arch':
      return (
        <S size={size}>
          <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />
          <path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3" />
        </S>
      );
    case 'runtime':
      return (
        <S size={size}>
          <path d="M8.5 4.5c-2 0-2.5 1-2.5 2.5v2.5c0 1.2-.8 2-2 2.5 1.2.5 2 1.3 2 2.5V17c0 1.5.5 2.5 2.5 2.5M15.5 4.5c2 0 2.5 1 2.5 2.5v2.5c0 1.2.8 2 2 2.5-1.2.5-2 1.3-2 2.5V17c0 1.5-.5 2.5-2.5 2.5" />
        </S>
      );
    case 'api':
      return (
        <S size={size}>
          <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
          <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2" />
        </S>
      );
    case 'db':
      return (
        <S size={size}>
          <ellipse cx="12" cy="6" rx="7" ry="2.5" />
          <path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
        </S>
      );
    case 'scale':
      return (
        <S size={size}>
          <path d="M3.5 17.5 9 12l3.5 3.5 8-8" />
          <path d="M15 7.5h5.5V13" />
        </S>
      );
    case 'infra':
      return (
        <S size={size}>
          <path d="M12 3.5 20 8v8l-8 4.5L4 16V8z" />
          <path d="M4 8l8 4.5L20 8M12 12.5v8" />
        </S>
      );
    case 'design':
      return (
        <S size={size}>
          <rect x="3.5" y="4" width="7" height="6" rx="1.5" />
          <rect x="13.5" y="4" width="7" height="6" rx="1.5" />
          <rect x="8.5" y="14" width="7" height="6" rx="1.5" />
          <path d="M7 10v2h10v-2M12 12v2" />
        </S>
      );
    case 'dist':
      return (
        <S size={size}>
          <circle cx="12" cy="5.5" r="2.2" />
          <circle cx="5.5" cy="17.5" r="2.2" />
          <circle cx="18.5" cy="17.5" r="2.2" />
          <path d="M10.8 7.4 6.7 15.6M13.2 7.4l4.1 8.2M7.7 17.5h8.6" />
        </S>
      );
    case 'dsa':
      return (
        <S size={size}>
          <circle cx="12" cy="5" r="2.2" />
          <circle cx="6.5" cy="12.5" r="2.2" />
          <circle cx="17.5" cy="12.5" r="2.2" />
          <circle cx="4" cy="19.5" r="1.8" />
          <circle cx="9" cy="19.5" r="1.8" />
          <path d="M10.6 6.8 7.9 10.7M13.4 6.8l2.7 3.9M5.8 14.6 4.6 17.8M7.2 14.6l1.2 3.2" />
        </S>
      );
    case 'eng':
      return (
        <S size={size}>
          <circle cx="6" cy="5.5" r="2" />
          <circle cx="6" cy="18.5" r="2" />
          <circle cx="18" cy="9" r="2" />
          <path d="M6 7.5v9M18 11c0 3-3 4-6 4.5-2.4.4-4.6 1-5.6 1.8" />
        </S>
      );
    case 'bigdata':
      return (
        <S size={size}>
          <path d="M4 20V10M9 20V5M14 20v-8M19 20V8M3 20.5h18" />
        </S>
      );
    case 'capstone':
      return (
        <S size={size}>
          <path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v3.5M8.5 20h7M10 16.5h4" />
        </S>
      );
    default:
      return <IconGrid />;
  }
}
