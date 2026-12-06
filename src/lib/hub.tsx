// App-wide listening. The microphone is on only while listening: a timed listen (tap), while
// the button is held (hold), or for the whole song until Stop (continuous).
//
// Free by default, everything on the phone:
//  - the phone records the sound (low-cut and clapping filter) for tune matching and
//    Shazam-style fingerprints, which run on the phone;
//  - words come from the browser's own speech recognition, which costs nothing.
// Optional, paid (admin switch, off by default): "ai" sends short clips through Jai's server
// to Whisper, which hears crowd singing better.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSpeech } from './speech'
import { useAccount } from './account'
import { recordMic, rms, SAMPLE_RATE, unlockAudio, type ClapStats, type LiveRecording } from './audio'
import { speechSupported, type ListenState } from './speech'
import { cloudAsrConfigured, promptFor, transcribe, type AsrLang } from './asr'
import { readConfig, useConfig } from './config'

/** Heard words, oldest first. `times` (performance.now() ms when each word was sung) comes with the AI engine. */
type Handler = (words: string[], times?: number[]) => void
export type Engine = 'ai' | 'basic'

const CHUNK_MS = 4000 // how often a clip is sent while listening
const OVERLAP_S = 1.5 // each clip repeats the end of the last one so no word is cut in half
const SILENCE_RMS = 0.004 // quieter clips are not sent (no cost for silence)

interface ListenOptions {
  prompt?: string
  /** Record the sound for tune matching, fingerprints and clapping (default on). */
  tune?: boolean
}

interface Hub {
  /** True from pressing until the last clip has been understood. */
  active: boolean
  listening: boolean
  secondsLeft: number
  engine: Engine
  error: string | null
  transcript: string
  listenFor(ms: number, opts?: ListenOptions): void
  stop(): void
  /** Audio heard so far in this listen (16 kHz, low-cut only), for tune matching. */
  tuneAudio(): Float32Array | null
  /** Clapping heard during this listen (pace and strength), live. */
  clapStats(): ClapStats | null
  /** The audio (low-cut and clap-filtered) and clapping of the listen that just ended. */
  lastListen(): LastListen | null
  inject(text: string): void
  subscribe(h: Handler): () => void
  /** The microphone recording (sound level, tune, fingerprints). */
  mic: MicState
  micError: string | null
  /** Loudness right now, 0 to about 0.3. */
  level(): number
  /** The browser's word recognition. */
  words: ListenState | 'unsupported'
  wordsError: string | null
  heardWords: boolean
}

export type MicState = 'off' | 'starting' | 'on' | 'error'

function micMessage(e: Error): string {
  if (e.name === 'NotAllowedError') return 'Microphone access was blocked. Allow the microphone for this site (on iPhone: the "aA" or settings icon in the address bar → Website Settings → Microphone → Allow), then reload.'
  if (e.name === 'NotFoundError') return 'No microphone was found on this device.'
  if (e.name === 'NotReadableError') return 'Another app is using the microphone. Close it and try again.'
  return `Could not start the microphone: ${e.message}`
}

export interface LastListen {
  audio: Float32Array
  claps: ClapStats | null
  /** performance.now() when its audio started. */
  startedAt: number
}

const Ctx = createContext<Hub | null>(null)

/** The paid AI engine runs only when the admin has switched it on and the server is set up. */
export function effectiveEngine(choice: string | undefined, cloudAi = readConfig().cloudAi): Engine {
  if (!cloudAi || !cloudAsrConfigured || choice === 'basic') return 'basic'
  return 'ai'
}

export function HubProvider({ children }: { children: ReactNode }) {
  const { prefs } = useAccount()
  const config = useConfig()
  const engine = effectiveEngine(prefs.settings.engine, config.cloudAi)
  const lang = prefs.settings.listenLang
  const handlers = useRef(new Set<Handler>())
  const [typed, setTyped] = useState('')
  const [aiText, setAiText] = useState('')
  const [aiError, setAiError] = useState<string | null>(null)
  const [pending, setPending] = useState(0)
  const emit = useCallback<Handler>((w, t) => handlers.current.forEach((h) => h(w, t)), [])
  const speech = useSpeech(lang, (w) => emit(w))

  const [secondsLeft, setSecondsLeft] = useState(0)
  const [mic, setMic] = useState<MicState>('off')
  const [micError, setMicError] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const deadline = useRef(0)
  const rec = useRef<LiveRecording | null>(null)
  const sent = useRef(0) // samples already sent
  const lastWordAt = useRef(0)
  const inflight = useRef(false)
  const prompt = useRef('')
  const session = useRef(0)
  const last = useRef<LastListen | null>(null)
  const snapshot = () => {
    const r = rec.current
    if (r) last.current = { audio: r.rawSamples(), claps: r.clapStats(), startedAt: r.startedAt }
  }

  /** Send audio recorded since the last clip (plus a little overlap) to Whisper. */
  const sendClip = useCallback(
    async (final: boolean) => {
      const r = rec.current
      if (!r || (inflight.current && !final)) return
      // Positions count from the start of the listen; the recorder keeps only the last 40 s.
      const all = r.samples()
      const base0 = r.dropped()
      const end = base0 + all.length
      const from = Math.max(base0, sent.current - Math.round(OVERLAP_S * SAMPLE_RATE))
      if (end - sent.current < SAMPLE_RATE * 1.2) return
      const clip = all.slice(from - base0)
      sent.current = end
      if (rms(clip) < SILENCE_RMS) return
      const my = session.current
      inflight.current = true
      setPending((p) => p + 1)
      try {
        const t = await transcribe(clip, lang.slice(0, 2) as AsrLang, prompt.current)
        if (my !== session.current) return
        setAiText(t.text.trim().split(/\s+/).slice(-14).join(' '))
        const base = r.startedAt + (from / SAMPLE_RATE) * 1000
        const words: string[] = []
        const times: number[] = []
        if (t.words.length) {
          for (const w of t.words) {
            const at = base + w.start * 1000
            if (at <= lastWordAt.current + 60) continue // already heard in the overlap
            words.push(w.word)
            times.push(at)
            lastWordAt.current = at
          }
        } else if (t.text) {
          words.push(...t.text.trim().split(/\s+/))
        }
        if (words.length) emit(words, times.length === words.length ? times : undefined)
      } catch (e) {
        if (my === session.current) setAiError((e as Error).message)
      } finally {
        inflight.current = false
        setPending((p) => p - 1)
      }
    },
    [emit, lang],
  )

  const endAi = useCallback(
    (flush: boolean) => {
      const r = rec.current
      if (!r) return
      if (flush) sendClip(true).finally(() => r.stop())
      else {
        session.current++ // ignore answers still on the way
        r.stop()
      }
      rec.current = null
    },
    [sendClip],
  )

  const { stop: speechStop, start: speechStart } = speech

  const finish = useCallback(
    (flush: boolean) => {
      window.clearInterval(timer.current)
      setSecondsLeft(0)
      snapshot()
      if (engine === 'ai') endAi(flush)
      else {
        session.current++
        speechStop()
        rec.current?.stop()
        rec.current = null
      }
      setMic((m) => (m === 'error' ? m : 'off'))
    },
    [engine, endAi, speechStop],
  )

  const stop = useCallback(() => finish(false), [finish])

  const listenFor = useCallback(
    (ms: number, opts?: ListenOptions) => {
      window.clearInterval(timer.current)
      deadline.current = Date.now() + ms
      setSecondsLeft(Math.ceil(ms / 1000))
      setAiError(null)
      setAiText('')
      setMicError(null)
      setMic('starting')
      last.current = null
      // Must happen inside the tap, or iPhones keep the audio engine asleep.
      unlockAudio()
      const my = ++session.current
      if (engine === 'ai') {
        sent.current = 0
        lastWordAt.current = 0
        prompt.current = opts?.prompt ?? promptFor(lang.slice(0, 2) as AsrLang)
        recordMic(true)
          .then((r) => {
            if (my !== session.current) return r.stop()
            rec.current = r
            setMic('on')
          })
          .catch((e: Error) => {
            window.clearInterval(timer.current)
            setSecondsLeft(0)
            setMic('error')
            setAiError(micMessage(e))
          })
      } else {
        speechStart()
        // Also record the sound, for tune matching, fingerprints and clapping (all on the phone).
        if (opts?.tune !== false) {
          recordMic(false)
            .then((r) => {
              if (my !== session.current || deadline.current < Date.now()) return r.stop()
              rec.current = r
              setMic('on')
            })
            .catch((e: Error) => {
              setMic('error')
              setMicError(micMessage(e))
            })
        } else setMic('off')
      }
      let lastChunk = Date.now()
      timer.current = window.setInterval(() => {
        const left = Math.ceil((deadline.current - Date.now()) / 1000)
        if (left <= 0) {
          finish(true)
          return
        }
        setSecondsLeft(left)
        if (engine === 'ai' && Date.now() - lastChunk >= CHUNK_MS) {
          lastChunk = Date.now()
          sendClip(false)
        }
      }, 250)
    },
    [engine, lang, speechStart, finish, sendClip],
  )

  // Give up only when nothing can listen: no words and no microphone recording.
  const wordsDead = !speechSupported || speech.state === 'error'
  useEffect(() => {
    if (engine === 'basic' && wordsDead && mic === 'error') {
      window.clearInterval(timer.current)
      setSecondsLeft(0)
    }
  }, [engine, wordsDead, mic])

  useEffect(() => () => {
    window.clearInterval(timer.current)
    rec.current?.stop()
  }, [])

  const subscribe = useCallback((h: Handler) => {
    handlers.current.add(h)
    return () => void handlers.current.delete(h)
  }, [])

  const inject = useCallback(
    (text: string) => {
      const words = text.trim().split(/\s+/).filter(Boolean)
      if (!words.length) return
      setTyped(words.slice(-14).join(' '))
      emit(words)
    },
    [emit],
  )

  // Test hook: lets automated tests and the browser console "sing" words.
  useEffect(() => {
    ;(window as unknown as { jaiHear?: (t: string) => void }).jaiHear = inject
    ;(window as unknown as { jaiLastListen?: () => LastListen | null }).jaiLastListen = () => last.current
  }, [inject])

  // The one message to show when listening can't work at all.
  const error = engine === 'ai' ? aiError : wordsDead && mic === 'error' ? micError ?? speech.error : null
  return (
    <Ctx.Provider
      value={{
        active: secondsLeft > 0 || pending > 0,
        listening: secondsLeft > 0,
        secondsLeft,
        engine,
        error,
        transcript: (engine === 'ai' ? aiText : speech.transcript) || typed,
        listenFor,
        stop,
        inject,
        subscribe,
        tuneAudio: () => rec.current?.rawSamples() ?? null,
        clapStats: () => rec.current?.clapStats() ?? null,
        lastListen: () => last.current,
        mic,
        micError,
        level: () => rec.current?.level() ?? 0,
        words: engine === 'ai' ? 'off' : speechSupported ? speech.state : 'unsupported',
        wordsError: engine === 'ai' ? null : speech.error,
        heardWords: speech.heardAny,
      }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useHub(): Hub {
  const c = useContext(Ctx)
  if (!c) throw new Error('useHub outside HubProvider')
  return c
}

export function useHeard(handler: Handler) {
  const hub = useHub()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => hub.subscribe((w, t) => ref.current(w, t)), [hub])
}
