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

export type ListenState = 'off' | 'starting' | 'on' | 'error'

export function useSpeech(lang: string, onWords: (words: string[]) => void) {
  const [state, setState] = useState<ListenState>('off')
  const [error, setError] = useState<string | null>(null)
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
    setState('starting')
    const launch = () => {
      const r = new Ctor()
      r.lang = lang
      r.continuous = true
      r.interimResults = true
      seen.current = new Map()
      r.onresult = (e) => {
        setState('on')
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
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          want.current = false
          setError('Microphone access was blocked. Allow the microphone for this site and try again.')
          setState('error')
          return
        }
        setError(`Listening problem: ${e.error}`)
      }
      r.onend = () => {
        // Browsers stop after silence or ~60 s; restart while the user still wants to listen.
        if (want.current) setTimeout(() => want.current && launch(), 150)
        else setState('off')
      }
      rec.current = r
      try {
        r.start()
        setState('on')
      } catch {
        setState('error')
      }
    }
    launch()
  }, [lang])

  useEffect(() => () => {
    want.current = false
    rec.current?.abort()
  }, [])

  return { state, error, transcript, start, stop, listening: state === 'on' || state === 'starting' }
}
