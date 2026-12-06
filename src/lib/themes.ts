// Colour themes. Each theme sets four base colours; every other colour on screen is
// mixed from these in CSS, so a custom theme only needs the same four.

export interface Palette {
  bg: string // page background
  text: string // main text
  accent: string // buttons and active controls
  highlight: string // the word being sung
}

export interface Theme extends Palette {
  id: string
  name: string
}

export const THEMES: Theme[] = [
  { id: 'marigold', name: 'Marigold', bg: '#fffaf2', text: '#2b1b12', accent: '#d9540b', highlight: '#ffc93c' },
  { id: 'night', name: 'Diya night', bg: '#160d0a', text: '#f7ece2', accent: '#ff9933', highlight: '#ffd36b' },
  { id: 'peacock', name: 'Peacock', bg: '#0b2230', text: '#e9f4f4', accent: '#2bb5a8', highlight: '#f5c542' },
  { id: 'lotus', name: 'Lotus', bg: '#fff5f7', text: '#3a1626', accent: '#c2306b', highlight: '#ffb3cc' },
  { id: 'tulsi', name: 'Tulsi', bg: '#f4f8ef', text: '#1d2b17', accent: '#3f7d2a', highlight: '#e8d44d' },
  { id: 'contrast', name: 'High contrast', bg: '#000000', text: '#ffffff', accent: '#ffe600', highlight: '#ffe600' },
]

export const CUSTOM_ID = 'custom'

function luminance(hex: string): number {
  const h = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Dark or light text, whichever reads better on this colour. */
export function inkOn(hex: string): string {
  return luminance(hex) > 0.36 ? '#1b1208' : '#ffffff'
}

export function isDark(hex: string): boolean {
  return luminance(hex) < 0.2
}

export function paletteFor(themeId: string, custom: Palette): Palette {
  if (themeId === CUSTOM_ID) return custom
  return THEMES.find((t) => t.id === themeId) ?? THEMES[0]
}

export function applyPalette(p: Palette, uiScale: number) {
  const s = document.documentElement.style
  s.setProperty('--bg', p.bg)
  s.setProperty('--text', p.text)
  s.setProperty('--accent', p.accent)
  s.setProperty('--accent-ink', inkOn(p.accent))
  s.setProperty('--hl', p.highlight)
  s.setProperty('--hl-ink', inkOn(p.highlight))
  s.colorScheme = isDark(p.bg) ? 'dark' : 'light'
  s.fontSize = `${Math.round(16 * uiScale * 100) / 100}px`
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', p.bg)
}
