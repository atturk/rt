import type { ReactNode } from 'react'

/** Icone a tratto nello stile di Excalidraw (20×20, 1.25). */
const Icon = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
)

export const UnitIcon = <Icon><path d="M6 4h9l4 4v12H6z" /><path d="M15 4v4h4M9 13h7M9 16h5" /></Icon>
export const LessonIcon = <Icon><rect x="4" y="7" width="13" height="13" rx="2" /><path d="M8 4h10a2 2 0 0 1 2 2v10" /><path d="m5 17 3-3 2 2 3-3 4 4" /></Icon>
export const DeviceIcon = <Icon><path d="M12 15V4m0 0L8 8m4-4 4 4M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></Icon>
export const CropIcon = <Icon><path d="M7 3v12a2 2 0 0 0 2 2h12M3 7h12a2 2 0 0 1 2 2v12" /></Icon>
export const DetachIcon = <Icon><rect x="3" y="11" width="11" height="10" rx="1.5" /><path d="m13 8 5.5-5.5L21 5l-5.500 5.500L12.500 11zM17 14v4M19 16h-4" /></Icon>
export const GoIcon = <Icon><path d="M5 5v14M9 12h11m0 0-4-4m4 4-4 4" /></Icon>
export const CopyIcon = <Icon><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></Icon>
export const TrashIcon = <Icon><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></Icon>
export const StyleIcon = <Icon><path d="M12 21a9 9 0 1 1 9-9c0 2-1.500 3-3.500 3H15a2 2 0 0 0-1.500 3.300c.8 1 .3 2.700-1.500 2.700z" /><circle cx="8" cy="11" r=".8" /><circle cx="12" cy="8" r=".8" /><circle cx="16" cy="11" r=".8" /></Icon>
export const CloseIcon = <Icon><path d="M6 6l12 12M18 6 6 18" /></Icon>
export const CheckIcon = <Icon><path d="m5 12.500 4.500 4.500L19 7.500" /></Icon>
export const KeysIcon = <Icon><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" /></Icon>
