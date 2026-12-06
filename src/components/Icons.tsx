const base = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }

export const MicIcon = () => (
  <svg {...base}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
)
export const ListIcon = () => (
  <svg {...base}><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.5" cy="6" r="1" /><circle cx="3.5" cy="12" r="1" /><circle cx="3.5" cy="18" r="1" /></svg>
)
export const UserIcon = () => (
  <svg {...base}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
)
export const TextIcon = () => (
  <svg {...base}><path d="M3 19 8 6l5 13M4.6 15h6.8M15 19l3.5-9 3.5 9M16 16.5h5" /></svg>
)
export const PlayIcon = () => (
  <svg {...base}><path d="M7 4v16l13-8z" fill="currentColor" /></svg>
)
export const PauseIcon = () => (
  <svg {...base}><path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor" /></svg>
)
export const RestartIcon = () => (
  <svg {...base}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>
)
export const ChevronLeft = () => (
  <svg {...base}><path d="m15 18-6-6 6-6" /></svg>
)
export const ChevronUp = () => (
  <svg {...base}><path d="m18 15-6-6-6 6" /></svg>
)
export const ChevronDown = () => (
  <svg {...base}><path d="m6 9 6 6 6-6" /></svg>
)
export const StarIcon = ({ on }: { on: boolean }) => (
  <svg {...base} fill={on ? 'currentColor' : 'none'}><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" /></svg>
)
export const CloseIcon = () => (
  <svg {...base}><path d="M6 6l12 12M18 6 6 18" /></svg>
)
export const CheckIcon = () => (
  <svg {...base} strokeWidth={3}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
)
export const SyncIcon = () => (
  <svg {...base}><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5M3 21v-5h5" /></svg>
)
export const StopIcon = () => (
  <svg {...base}><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>
)
export const BookIcon = () => (
  <svg {...base}><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5M8 7h7" /></svg>
)
