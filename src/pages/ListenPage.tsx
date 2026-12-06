import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount } from '../lib/account'
import { useHeard, useHub } from '../lib/hub'
import { songTitle, SONGS_BY_ID, type Song } from '../lib/library'
import { identify, identifySounds, isConfident, soundsConfident, type Candidate } from '../lib/match'
import { go } from '../lib/route'
import { phoneticKey } from '../lib/script'
import { SAMPLE_RATE } from '../lib/audio'
import { speechSupported } from '../lib/speech'
import { CheckIcon, ListIcon, MicIcon, StopIcon } from '../components/Icons'
import Mandala from '../components/Mandala'
import { contourTimed, matchMelody, melodyConfident, melodyLikely, placeInSong, refTime, type MelodyMatch } from '../lib/melody'
import { fingerprintQuery, matchPrint, printConfident, unpackPrint, type PrintRef } from '../lib/fingerprint'
import { useRefs } from '../lib/refStore'
import { useConfig, type ListenMode } from '../lib/config'

const LANGS = [
  { v: 'hi-IN', label: 'Hindi' },
  { v: 'gu-IN', label: 'Gujarati' },
  { v: 'en-IN', label: 'English' },
] as const

/** How long the microphone stays on, by listening mode. */
const LISTEN_MS: Record<ListenMode, number> = { tap: 12000, hold: 30000, continuous: 60 * 60 * 1000 }
const SUCCESS_MS = 500

type Phase = 'idle' | 'listening' | 'success' | 'missed'
type By = 'words' | 'tune' | 'both' | 'recording'

const BY_TEXT: Record<By, string> = {
  words: 'Recognised by its words',
  tune: 'Recognised by its tune',
  both: 'Recognised by its words and tune',
  recording: 'Recognised the recording being played',
}

/** Three short steps for each listening mode, shown above the button. */
const STEPS: Record<ListenMode, string[]> = {
  tap: [
    'Wait until people start singing.',
    'Tap Listen below and point your phone at the singers.',
    'In a few seconds the words appear here and follow along.',
  ],
  hold: [
    'When people start singing, press and hold Listen below.',
    'Keep holding until it says Success.',
    'Let go. The words appear here and follow along.',
  ],
  continuous: [
    'When people start singing, tap Listen below.',
    'In a few seconds the words appear here.',
    'Jai keeps listening to stay on the right word. Tap Stop when you are done.',
  ],
}

export default function ListenPage() {
  const hub = useHub()
  const config = useConfig()
  const mode = config.listenMode
  const { prefs, setSettings } = useAccount()
  const keys = useRef<string[]>([])
  const [cands, setCands] = useState<Candidate[]>([])
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [found, setFound] = useState<{ song: Song; at: number; by: By } | null>(null)
  const [tune, setTune] = useState<MelodyMatch[]>([])
  const [startedAt, setStartedAt] = useState(0)
  const [now, setNow] = useState(0)
  const holding = useRef(false)
  const wordsTop = useRef<Candidate | null>(null)
  const refs = useRefs()
  const prints = useMemo<PrintRef[]>(
    () => refs.filter((r) => r.print?.length).map((r) => ({ id: r.id, songId: r.songId, seconds: r.seconds, print: unpackPrint(r.print!) })),
    [refs],
  )
  const phaseRef = useRef<Phase>('idle')
  const script = prefs.settings.script

  const setP = (p: Phase) => {
    phaseRef.current = p
    setPhase(p)
  }

  useHeard((words) => {
    if (phaseRef.current !== 'listening') return
    const next = [...keys.current, ...words.map(phoneticKey)].slice(-40)
    keys.current = next
    // Sounds first (copes with misheard and run-together words); the older word-by-word
    // score only counts when it agrees.
    const bySound = identifySounds(next)
    const byWord = identify(next)
    const top = bySound[0]
    const shown = bySound.filter((c) => c.sure >= 0.3).slice(0, 3)
    setCands(shown)
    wordsTop.current = top && top.sure >= 0.35 ? top : null
    if (soundsConfident(bySound) || (isConfident(byWord) && byWord[0].song === top?.song && top.sure >= 0.3))
      succeed(top.song, top.position, 'words')
  })

  // On the phone, every 2 seconds: is a known recording playing (fingerprint)? Whose tune is it?
  useEffect(() => {
    if (phase !== 'listening' || !refs.length) return
    const id = window.setInterval(() => {
      if (phaseRef.current !== 'listening') return
      const audio = hub.tuneAudio()
      if (!audio || audio.length < SAMPLE_RATE * 4) return
      if (prints.length) {
        const pm = matchPrint(fingerprintQuery(audio.slice(-SAMPLE_RATE * 8), SAMPLE_RATE), prints)
        const song = pm[0] && SONGS_BY_ID.get(pm[0].songId)
        if (song && printConfident(pm)) {
          const ref = refs.find((r) => r.id === pm[0].ref.id)
          return succeed(song, ref ? placeInSong(song, ref, pm[0].at * ref.seconds) : Math.round(pm[0].at * (song.words.length - 1)), 'recording')
        }
      }
      const m = matchMelody(contourTimed(audio.slice(-SAMPLE_RATE * 15), SAMPLE_RATE).contour, refs)
      setTune(m.slice(0, 3))
      const top = m[0]
      const song = top && SONGS_BY_ID.get(top.songId)
      if (!song) return
      const w = wordsTop.current
      if (w && w.song.id === song.id && melodyLikely(m)) succeed(song, w.position, 'both')
      else if (melodyConfident(m)) succeed(song, placeInSong(song, top.ref, refTime(top.ref, Math.round(top.at * top.ref.contour.length))), 'tune')
    }, 2000)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, refs, prints])

  // A clock for the petal ring and the sound meter.
  const loudest = useRef(0)
  useEffect(() => {
    if (phase !== 'listening') return
    const id = window.setInterval(() => {
      setNow(performance.now())
      loudest.current = Math.max(loudest.current, hub.level())
    }, 200)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  function open(f: { song: Song; at: number; by?: By }) {
    const held = mode === 'hold' && holding.current ? '&held=1' : ''
    go(`song/${f.song.id}?at=${f.at}&from=listen${f.by ? `&by=${f.by}` : ''}${held}${mode === 'continuous' ? '&live=1' : ''}`)
  }

  function succeed(song: Song, position: number, by: By) {
    if (phaseRef.current === 'success') return
    // The microphone goes off as soon as the song is known, unless it should follow the whole song.
    if (mode !== 'continuous') hub.stop()
    setP('success')
    // The singers keep going while "Success" shows, so open a little further on.
    const ahead = Math.round((prefs.settings.tempos[song.id] ?? song.tempo) * (SUCCESS_MS / 1000))
    setFound({ song, at: Math.min(song.words.length - 1, position + 1 + ahead), by })
  }

  // After Success the words take the place of these instructions, after a short green flash.
  useEffect(() => {
    if (phase !== 'success' || !found) return
    const t = window.setTimeout(() => open(found), SUCCESS_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, found])

  // The listen ended without a confident match.
  useEffect(() => {
    if (phase === 'listening' && !hub.active) setP(hub.error ? 'idle' : 'missed')
  }, [hub.active, phase, hub.error])

  const start = () => {
    keys.current = []
    setCands([])
    setTune([])
    wordsTop.current = null
    loudest.current = 0
    setFound(null)
    setStartedAt(performance.now())
    setNow(performance.now())
    setP('listening')
    hub.listenFor(LISTEN_MS[mode])
  }

  const stop = () => {
    hub.stop()
    setP(cands.length || tune.length ? 'missed' : 'idle')
  }

  // Tap and continuous: one tap starts, another stops.
  const onTap = () => {
    if (mode === 'hold') return
    if (phaseRef.current === 'listening') stop()
    else start()
  }

  // Hold: listen while pressed.
  const onDown = (e: React.PointerEvent) => {
    if (mode !== 'hold') return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    holding.current = true
    start()
  }
  const onUp = () => {
    if (mode !== 'hold' || !holding.current) return
    holding.current = false
    if (phaseRef.current === 'listening') stop()
  }
  const onKey = (e: React.KeyboardEvent, down: boolean) => {
    if (mode !== 'hold' || (e.key !== ' ' && e.key !== 'Enter') || e.repeat) return
    e.preventDefault()
    if (down) {
      holding.current = true
      start()
    } else onUp()
  }

  const listening = phase === 'listening'
  const elapsed = listening ? Math.max(0, now - startedAt) : 0
  const progress = phase === 'success' ? 1 : mode === 'tap' ? elapsed / LISTEN_MS.tap : mode === 'hold' ? Math.min(1, elapsed / 15000) : listening ? 1 : 0
  const best = cands[0]?.score ?? 1

  const label =
    phase === 'success'
      ? 'Success'
      : listening
        ? mode === 'tap'
          ? hub.secondsLeft > 0 ? `${hub.secondsLeft}` : '…'
          : mode === 'hold'
            ? 'Listening'
            : 'Stop'
        : mode === 'hold'
          ? 'Hold'
          : 'Listen'

  const showResults = (listening || phase === 'missed') && (tune.length > 0 || cands.length > 0 || !!hub.transcript)

  return (
    <section className={`listen ${phase}`}>
      {/* Top: everything to read. The button stays at the bottom, under the thumb. */}
      <div className="listen-top" role="status" aria-live="polite">
        {phase === 'success' && found ? (
          <div className="listen-say">
            <p className="kicker">Success</p>
            <h1 className="found-title">{songTitle(found.song, script)}</h1>
            <p className="lead">
              {script !== 'en' && <>{found.song.title.en} · </>}
              {BY_TEXT[found.by]}
            </p>
          </div>
        ) : listening ? (
          <div className="listen-say">
            <p className="kicker">{mode === 'continuous' ? 'Listening along' : 'Listening'}</p>
            <h1>
              {mode === 'hold' ? 'Keep holding…' : mode === 'continuous' ? 'Finding the bhajan…' : 'Finding the bhajan…'}
            </h1>
            <p className="lead">
              {mode === 'hold'
                ? 'Let go when it says Success.'
                : mode === 'continuous'
                  ? 'The words will appear here. Tap Stop to turn the microphone off.'
                  : 'Point your phone at the singers. The words will appear here.'}
            </p>
          </div>
        ) : phase === 'missed' ? (
          <div className="listen-say">
            <p className="kicker">Not sure yet</p>
            <h1>Let's try again</h1>
            <p className="lead">
              {mode === 'hold' ? 'Hold a little longer, closer to the singers.' : 'Try again closer to the singers.'}{' '}
              {showResults ? 'Or pick one of the songs below.' : ''}
            </p>
          </div>
        ) : (
          <div className="listen-say">
            <h1>Which bhajan is this?</h1>
            <ol className="steps">
              {STEPS[mode].map((t, i) => (
                <li key={i}>
                  <span className="step-n">{i + 1}</span>
                  <span>{t}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {listening && <ListenStatus level={hub.level()} seconds={elapsed / 1000} refs={refs.length} />}
        {phase === 'missed' && <p className="why">{missedReason(loudest.current, hub.heardWords, hub.transcript, refs.length)}</p>}

        {showResults && (
          <div className="heard">
            {listening && hub.transcript && <p className="heard-text">“{hub.transcript}”</p>}
            <ul className="cands">
              {cands.map((c) => (
                <li key={c.song.id}>
                  <button onClick={() => go(`song/${c.song.id}?at=${c.position}&from=listen`)}>
                    <span className="cand-title">{songTitle(c.song, script)}</span>
                    <span className="cand-sub">{c.song.title.en} · by words</span>
                    <span className="bar"><span style={{ width: `${Math.round((c.score / best) * 100)}%` }} /></span>
                  </button>
                </li>
              ))}
              {tune
                .filter((t) => !cands.some((c) => c.song.id === t.songId))
                .map((t) => {
                  const song = SONGS_BY_ID.get(t.songId)
                  return song ? (
                    <li key={t.songId}>
                      <button onClick={() => go(`song/${song.id}?at=${placeInSong(song, t.ref, refTime(t.ref, Math.round(t.at * t.ref.contour.length)))}&from=listen`)}>
                        <span className="cand-title">{songTitle(song, script)}</span>
                        <span className="cand-sub">{song.title.en} · by tune</span>
                        <span className="bar"><span style={{ width: `${Math.round(Math.max(5, 100 - t.cost * 150))}%` }} /></span>
                      </button>
                    </li>
                  ) : null
                })}
            </ul>
          </div>
        )}

        {!listening && phase !== 'success' && (
          <details className="listen-more">
            <summary>No microphone? Type words or pick a song</summary>
            <form
              className="typein"
              onSubmit={(e) => {
                e.preventDefault()
                if (!typed.trim()) return
                keys.current = []
                setP('listening')
                hub.inject(typed)
                if (phaseRef.current === 'listening') setP('missed')
                setTyped('')
              }}
            >
              <label htmlFor="typein" className="sr-only">Words you hear</label>
              <div className="field-row">
                <input id="typein" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="jai jagdish hare · जय गणेश देवा" />
                <button type="submit" className="btn primary">Find</button>
              </div>
            </form>
            <div className="listen-foot">
              <a href="#/songs" className="btn"><ListIcon />All songs</a>
              <label className="lang-pick">
                Singing in
                <select
                  value={prefs.settings.listenLang}
                  onChange={(e) => setSettings({ listenLang: e.target.value as typeof prefs.settings.listenLang })}
                >
                  {LANGS.map((l) => (
                    <option key={l.v} value={l.v}>{l.label}</option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        )}
        {!speechSupported && phase === 'idle' && <p className="notice">This browser can't recognise words, so Jai will go by the tune only. Chrome, Edge and Safari can also hear the words.</p>}
        {hub.error && <p className="notice">{hub.error}</p>}
      </div>

      {/* Bottom: the one big button. */}
      <div className="listen-bottom">
        <Mandala progress={progress} state={phase === 'success' ? 'success' : listening ? 'listening' : 'idle'}>
          <button
            className={`mic ${listening ? 'on' : ''} ${phase === 'success' ? 'done' : ''} mode-${mode}`}
            onClick={onTap}
            onPointerDown={onDown}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onKeyDown={(e) => onKey(e, true)}
            onKeyUp={(e) => onKey(e, false)}
            onContextMenu={(e) => e.preventDefault()}
            aria-pressed={listening}
            aria-label={mode === 'hold' ? 'Press and hold to listen' : listening ? 'Stop listening' : 'Listen'}
          >
            {phase === 'success' ? <CheckIcon /> : listening && mode === 'continuous' ? <StopIcon /> : <MicIcon />}
            <span className="mic-label">{label}</span>
          </button>
        </Mandala>
      </div>
    </section>
  )
}

/** Why a listen found nothing, in plain words. */
function missedReason(loudest: number, heardWords: boolean, transcript: string, refs: number): string {
  if (loudest < 0.002 && !heardWords) return "Jai didn't hear any sound. Check that nothing covers the microphone at the bottom of the phone, and that the singing is loud enough where you are."
  if (heardWords) return `Jai heard “${transcript.split(/\s+/).slice(-8).join(' ')}”, but that doesn't match any song in the list yet. Try again when the main lines are being sung.`
  if (!refs) return 'Jai heard sound but couldn\'t make out any words. There are no reference recordings yet, so it can\'t match the tune either. Ask your admin to add some under Admin → Reference recordings.'
  return "Jai heard sound but couldn't make out the words or match the tune yet."
}

/** Live feedback while listening: is the microphone hearing anything, are words coming through? */
function ListenStatus({ level, seconds, refs }: { level: number; seconds: number; refs: number }) {
  const hub = useHub()
  const pct = Math.min(100, Math.round(Math.sqrt(Math.min(1, level / 0.15)) * 100))
  const quiet = hub.mic === 'on' && level < 0.002 && seconds > 3.5
  const micText =
    hub.mic === 'error'
      ? hub.micError
      : hub.mic === 'starting' || hub.mic === 'off'
        ? 'Starting the microphone…'
        : quiet
          ? 'Very quiet. Is something covering the microphone?'
          : 'Hearing sound'
  const wordsText =
    hub.words === 'unsupported'
      ? "This browser can't pick out words. Safari or Chrome can."
      : hub.words === 'error'
        ? hub.wordsError
        : hub.heardWords
          ? 'Hearing words'
          : seconds > 6
            ? 'No words yet. Hold the phone closer to the singers.'
            : 'Listening for words…'
  return (
    <ul className="status" aria-live="off">
      <li className={hub.mic === 'error' ? 'bad' : quiet ? 'warn' : hub.mic === 'on' ? 'ok' : ''}>
        <span className="status-k">Sound</span>
        <span className="meter" aria-hidden="true"><span style={{ width: `${hub.mic === 'on' ? pct : 0}%` }} /></span>
        <span className="status-v">{micText}</span>
      </li>
      <li className={hub.words === 'error' || hub.words === 'unsupported' ? 'bad' : hub.heardWords ? 'ok' : ''}>
        <span className="status-k">Words</span>
        <span className="status-v">{wordsText}</span>
      </li>
      {refs === 0 && (
        <li className="warn">
          <span className="status-k">Tune</span>
          <span className="status-v">No reference recordings yet, so Jai goes by the words only.</span>
        </li>
      )}
    </ul>
  )
}
