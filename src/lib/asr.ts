// Cloud speech-to-text for sung Hindi and Gujarati.
// Short clips (a few seconds) go to Jai's own small server (server/), which forwards
// them to Whisper large-v3-turbo on Groq. The API key never reaches the phone.
import { SONGS } from './library'
import { toWav } from './audio'

export const ASR_URL = (import.meta.env.VITE_ASR_URL as string | undefined) || ''
export const cloudAsrConfigured = !!ASR_URL

export interface TimedWord { word: string; start: number; end: number }
export interface Transcript { text: string; words: TimedWord[] }

export type AsrLang = 'hi' | 'gu' | 'en'

/** Words from the lyrics, given to Whisper as a hint so it spells sung words the way the
 *  lyrics do (Whisper allows a prompt of up to 224 tokens). */
export function promptFor(lang: AsrLang, nearText?: string): string {
  if (nearText) return nearText.slice(0, 220)
  const firstLines = SONGS.map((s) => (lang === 'en' ? s.firstLine.en : lang === 'gu' ? s.firstLine.gu : s.firstLine.hi))
  return firstLines.join(' । ').slice(0, 220)
}

export async function transcribe(samples: Float32Array, lang: AsrLang, prompt: string, signal?: AbortSignal): Promise<Transcript> {
  if (!ASR_URL) throw new Error('AI listening is not connected yet.')
  const form = new FormData()
  form.append('file', toWav(samples), 'clip.wav')
  form.append('language', lang)
  form.append('prompt', prompt)
  const res = await fetch(ASR_URL, { method: 'POST', body: form, signal })
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many listens in a short time. Wait a moment.' : `AI listening failed (${res.status}).`)
  const data = (await res.json()) as { text?: string; words?: TimedWord[] }
  return { text: data.text ?? '', words: data.words ?? [] }
}
