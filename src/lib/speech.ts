// Thin wrapper over the browser's built-in speech recognition (Chrome, Edge, Safari).
// It keeps listening across the engine's automatic stops and reports only new words.
import { useCallback, useEffect, useRef, useState } from 'react'

interface RecResult { isFinal: boolean; 0: { transcript: string } }
interface RecEvent { resultIndex: number; results: ArrayLike<RecResult> }
interface Recognizer {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: RecEvent) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}

function getCtor(): (new () => Recognizer) | null {
  const w = window as unknown as Record<string, unknown>
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => Recognizer) | null
}

export const speechSupported = typeof window !== 'undefined' && !!getCtor()

/** iPhone or iPad (iPads say they are Macs, but have touch). */
export const isIOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

/** Plain words for the browser's speech errors. */
function explain(code: string): string {
  switch (code) {
    case 'not-allowed':
      return isIOS
        ? 'Word recognition was blocked. In Settings → Apps → Safari → Microphone, choose Allow, then reload the page.'
        : 'Microphone access was blocked. Allow the microphone for this site and try again.'
    case 'service-not-allowed':
      return isIOS
        ? 'Word recognition is off on this iPhone. Turn on Settings → General → Keyboard → Enable Dictation, then try again.'
        : 'This browser has word recognition turned off.'
    case 'audio-capture':
      return 'Word recognition could not use the microphone.'
    case 'network':
      return 'Word recognition needs an internet connection.'
    case 'language-not-supported':
      return 'Word recognition does not support this language here. Try another language under "Singing in".'
    default:
      return `Word recognition stopped (${code}).`
  }
}

export type ListenState = 'off' | 'starting' | 'on' | 'error'

export function useSpeech(lang: string, onWords: (words: string[]) => void) {
  const [state, setState] = useState<ListenState>('off')
  const [error, setError] = useState<string | null>(null)
  const [heardAny, setHeardAny] = useState(false)
  const launches = useRef(0)
  const [transcript, setTranscript] = useState('')
  const rec = useRef<Recognizer | null>(null)
  const want = useRef(false)
  const seen = useRef<Map<number, number>>(new Map())
  const cb = useRef(onWords)
  cb.current = onWords

  const stop = useCallback(() => {
    want.current = false
    rec.current?.abort()
    rec.current = null
    setState('off')
  }, [])

  const start = useCallback(() => {
    const Ctor = getCtor()
    if (!Ctor) {
      setError('This browser cannot listen. Use Chrome, Edge or Safari, or pick the song from the list.')
      setState('error')
      return
    }
    want.current = true
    setError(null)
    setHeardAny(false)
    launches.current = 0
    setState('starting')
    const launch = () => {
      const r = new Ctor()
      r.lang = lang
      r.continuous = true
      r.interimResults = true
      seen.current = new Map()
      r.onresult = (e) => {
        setState('on')
        setHeardAny(true)
        const fresh: string[] = []
        let text = ''
        for (let i = 0; i < e.results.length; i++) {
          const res = e.results[i]
          const words = res[0].transcript.trim().split(/\s+/).filter(Boolean)
          if (i >= e.resultIndex) {
            const done = seen.current.get(i) ?? 0
            if (words.length > done) {
              fresh.push(...words.slice(done))
              seen.current.set(i, words.length)
            }
          }
          text += ' ' + res[0].transcript
        }
        setTranscript(text.trim().split(/\s+/).slice(-14).join(' '))
        if (fresh.length) cb.current(fresh)
      }
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return
        // Stop retrying on errors that won't go away by themselves. The rest of listening
        // (the sound recording) carries on.
        if (['not-allowed', 'service-not-allowed', 'language-not-supported', 'audio-capture'].includes(e.error)) want.current = false
        setError(explain(e.error))
        if (!want.current) setState('error')
      }
      r.onend = () => {
        // Browsers stop after silence or ~60 s; restart while the user still wants to listen
        // (but not in a tight loop if it keeps ending at once).
        if (want.current && launches.current < 40) setTimeout(() => want.current && launch(), launches.current > 3 ? 600 : 150)
        else setState((s) => (s === 'error' ? s : 'off'))
      }
      launches.current++
      rec.current = r
      try {
        r.start()
        setState('on')
      } catch (e) {
        want.current = false
        setError(explain((e as Error).name || 'start-failed'))
        setState('error')
      }
    }
    launch()
  }, [lang])

  useEffect(() => () => {
    want.current = false
    rec.current?.abort()
  }, [])

  return { state, error, transcript, heardAny, start, stop, listening: state === 'on' || state === 'starting' }
}
