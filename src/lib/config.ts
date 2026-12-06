// App-wide settings chosen by the admin (not by each person).
// Kept in this browser for testing, like the other admin edits; before a public launch
// they move to the shared database so every phone gets them.
import { useEffect, useState } from 'react'

export type ListenMode = 'tap' | 'hold' | 'continuous'

export interface AppConfig {
  /** How the Listen button works for everyone. */
  listenMode: ListenMode
  /** Paid cloud speech-to-text (Whisper). Off: everything runs free on the phone. */
  cloudAi: boolean
}

export const DEFAULT_CONFIG: AppConfig = { listenMode: 'tap', cloudAi: false }

const KEY = 'jai.config'
const listeners = new Set<() => void>()

export function readConfig(): AppConfig {
  try {
    return { ...DEFAULT_CONFIG, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<AppConfig>) }
  } catch {
    return DEFAULT_CONFIG
  }
}

export function saveConfig(patch: Partial<AppConfig>) {
  localStorage.setItem(KEY, JSON.stringify({ ...readConfig(), ...patch }))
  listeners.forEach((l) => l())
}

export function useConfig(): AppConfig {
  const [c, setC] = useState(readConfig)
  useEffect(() => {
    const l = () => setC(readConfig())
    listeners.add(l)
    window.addEventListener('storage', l)
    return () => {
      listeners.delete(l)
      window.removeEventListener('storage', l)
    }
  }, [])
  return c
}

export const LISTEN_MODES: { id: ListenMode; name: string; help: string }[] = [
  { id: 'tap', name: 'Tap to listen', help: 'Tap once. Jai listens for up to 12 seconds, says Success, then follows the song at its pace without the microphone. Re-sync listens again for a few seconds.' },
  { id: 'hold', name: 'Press and hold', help: 'Hold the button while people sing. When Jai says Success, let go: it follows the pace without the microphone. Hold Re-sync to listen again.' },
  { id: 'continuous', name: 'Listen all song', help: 'Tap once and Jai keeps listening for the whole song, keeping the highlight on the right word and adjusting the speed as people sing. Tap Stop to turn the microphone off.' },
]
