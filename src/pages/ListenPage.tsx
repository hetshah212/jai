import { useEffect, useRef, useState } from 'react'
import { useAccount } from '../lib/account'
import { useHeard, useHub } from '../lib/hub'
import { songTitle, type Song } from '../lib/library'
import { identify, isConfident, type Candidate } from '../lib/match'
import { go } from '../lib/route'
import { phoneticKey } from '../lib/script'
import { SAMPLE_RATE } from '../lib/audio'
import { speechSupported } from '../lib/speech'
import { CheckIcon, MicIcon } from '../components/Icons'
import EnginePick from '../components/EnginePick'
import { contourOf, matchMelody, melodyConfident, melodyLikely, type MelodyMatch } from '../lib/melody'
import { useRefs } from '../lib/refStore'
import { SONGS_BY_ID } from '../lib/library'

const LANGS = [
  { v: 'hi-IN', label: 'Hindi' },
  { v: 'gu-IN', label: 'Gujarati' },
  { v: 'en-IN', label: 'English (Indian)' },
] as const

/** How long the microphone stays on for one "Listen" press. */
const LISTEN_MS = 12000
const SUCCESS_MS = 1600

type Phase = 'idle' | 'listening' | 'success' | 'missed'

export default function ListenPage() {
  const hub = useHub()
  const { prefs, setSettings } = useAccount()
  const keys = useRef<string[]>([])
  const [cands, setCands] = useState<Candidate[]>([])
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [found, setFound] = useState<{ song: Song; at: number; by: 'words' | 'tune' | 'both' } | null>(null)
  const [tune, setTune] = useState<MelodyMatch[]>([])
  const wordsTop = useRef<Candidate | null>(null)
  const refs = useRefs()
  const phaseRef = useRef<Phase>('idle')
  const script = prefs.settings.script

  const setP = (p: Phase) => {
    phaseRef.current = p
    setPhase(p)
  }

  useHeard((words) => {
    if (phaseRef.current === 'success') return
    const next = [...keys.current, ...words.map(phoneticKey)].slice(-40)
    keys.current = next
    const ranked = identify(next)
    setCands(ranked.filter((c) => c.score > 0).slice(0, 3))
    wordsTop.current = ranked[0]?.score > 0 ? ranked[0] : null
    if (isConfident(ranked)) succeed(ranked[0].song, ranked[0].position, 'words')
  })

  // Tune matching, on the phone, every 2 seconds while listening.
  useEffect(() => {
    if (phase !== 'listening' || !refs.length) return
    const id = window.setInterval(() => {
      if (phaseRef.current !== 'listening') return
      const audio = hub.tuneAudio()
      if (!audio || audio.length < SAMPLE_RATE * 4) return
      const q = contourOf(audio.slice(-SAMPLE_RATE * 15), SAMPLE_RATE)
      const m = matchMelody(q, refs)
      setTune(m.slice(0, 3))
      const top = m[0]
      const song = top && SONGS_BY_ID.get(top.songId)
      if (!song) return
      const w = wordsTop.current
      if (w && w.song.id === song.id && melodyLikely(m)) succeed(song, w.position, 'both')
      else if (melodyConfident(m)) succeed(song, Math.round(top.at * (song.words.length - 1)), 'tune')
    }, 2000)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, refs])

  function succeed(song: Song, position: number, by: 'words' | 'tune' | 'both') {
    if (phaseRef.current === 'success') return
    hub.stop() // the mic goes off as soon as the song is known
    setP('success')
    // The singers keep going while "Success" shows, so open a little further on.
    const ahead = Math.round((prefs.settings.tempos[song.id] ?? song.tempo) * (SUCCESS_MS / 1000))
    const at = Math.min(song.words.length - 1, position + 1 + ahead)
    setFound({ song, at, by })
  }

  useEffect(() => {
    if (phase !== 'success' || !found) return
    const t = window.setTimeout(() => go(`song/${found.song.id}?at=${found.at}&from=listen`), SUCCESS_MS)
    return () => window.clearTimeout(t)
  }, [phase, found])

  // The timed listen ran out without a confident match.
  useEffect(() => {
    if (phase === 'listening' && !hub.active) setP(hub.error ? 'idle' : 'missed')
  }, [hub.active, phase, hub.error])

  const press = () => {
    if (phase === 'listening') {
      hub.stop()
      setP('idle')
      return
    }
    keys.current = []
    setCands([])
    setTune([])
    wordsTop.current = null
    setFound(null)
    setP('listening')
    hub.listenFor(LISTEN_MS, { tune: refs.length > 0 })
  }

  const best = cands[0]?.score ?? 1

  if (phase === 'success' && found) {
    return (
      <section className="listen">
        <div className="success" role="status">
          <span className="success-mark"><CheckIcon /></span>
          <p className="success-word">Success</p>
          <h1>{songTitle(found.song, script)}</h1>
          {script !== 'en' && <p className="lead">{found.song.title.en}</p>}
          <p className="fine">
            {found.by === 'tune' ? 'Recognised by its tune' : found.by === 'both' ? 'Recognised by its words and tune' : 'Recognised by its words'} · microphone off · opening the words…
          </p>
        </div>
      </section>
    )
  }

  const listening = phase === 'listening'

  return (
    <section className="listen">
      <div className="listen-hero">
        <button className={`mic ${listening ? 'on' : ''}`} onClick={press} aria-pressed={listening}>
          <span className="mic-ring" />
          <MicIcon />
          <span className="mic-label">{listening ? (hub.secondsLeft > 0 ? `Listening ${hub.secondsLeft}` : 'Checking…') : 'Listen'}</span>
        </button>
        {listening ? (
          <p className="hint">
            {hub.secondsLeft > 0
              ? `Hold your phone towards the singers. The microphone turns off by itself in ${hub.secondsLeft} seconds.`
              : 'Microphone off. Checking the last few seconds…'}
          </p>
        ) : phase === 'missed' ? (
          <p className="hint"><b>Jai couldn't tell which song this is yet.</b> Tap Listen to try again, closer to the singers, or pick below.</p>
        ) : (
          <ol className="steps">
            <li><b>1</b>Tap Listen while people sing</li>
            <li><b>2</b>Jai finds the song in a few seconds</li>
            <li><b>3</b>The mic turns off and the words appear</li>
          </ol>
        )}
        <label className="lang-pick">
          Singing in
          <select
            value={prefs.settings.listenLang}
            onChange={(e) => {
              hub.stop()
              setP('idle')
              setSettings({ listenLang: e.target.value as typeof prefs.settings.listenLang })
            }}
          >
            {LANGS.map((l) => (
              <option key={l.v} value={l.v}>{l.label}</option>
            ))}
          </select>
        </label>
        <EnginePick />
        {hub.engine === 'basic' && !speechSupported && (
          <p className="notice">This browser can't listen. Chrome, Edge or Safari can; meanwhile, type a line below or pick from the song list.</p>
        )}
        {hub.error && <p className="notice">{hub.error}</p>}
      </div>

      {(listening || phase === 'missed') && tune.length > 0 && (
        <div className="heard">
          <div className="heard-label">{phase === 'missed' ? 'Closest tunes' : 'Tune'}</div>
          <ul className="cands">
            {tune.map((t) => {
              const song = SONGS_BY_ID.get(t.songId)
              return song ? (
                <li key={t.songId}>
                  <button onClick={() => go(`song/${song.id}?at=${Math.round(t.at * (song.words.length - 1))}&from=listen`)}>
                    <span className="cand-title">{songTitle(song, script)}</span>
                    <span className="cand-sub">by tune · {song.title.en}</span>
                    <span className="bar"><span style={{ width: `${Math.round(Math.max(5, 100 - t.cost * 150))}%` }} /></span>
                  </button>
                </li>
              ) : null
            })}
          </ul>
        </div>
      )}

      {(listening || phase === 'missed') && (hub.transcript || cands.length > 0) && (
        <div className="heard">
          <div className="heard-label">{phase === 'missed' ? 'Is it one of these?' : 'Heard'}</div>
          {listening && <div className="heard-text">{hub.transcript || '…'}</div>}
          {cands.length > 0 && (
            <ul className="cands">
              {cands.map((c) => (
                <li key={c.song.id}>
                  <button onClick={() => go(`song/${c.song.id}?at=${c.position}&from=listen`)}>
                    <span className="cand-title">{songTitle(c.song, script)}</span>
                    <span className="cand-sub">{c.song.title.en}</span>
                    <span className="bar"><span style={{ width: `${Math.round((c.score / best) * 100)}%` }} /></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <form
        className="typein"
        onSubmit={(e) => {
          e.preventDefault()
          if (phaseRef.current !== 'listening') {
            keys.current = []
            setP('missed')
          }
          hub.inject(typed)
          setTyped('')
        }}
      >
        <label htmlFor="typein">No microphone? Type a few words you hear</label>
        <div className="row">
          <input id="typein" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="e.g. jai jagdish hare  or  जय गणेश देवा" />
          <button type="submit">Find</button>
        </div>
      </form>

      <p className="or">
        or <a href="#/songs" className="btn">Choose a song from the list</a>
      </p>

    </section>
  )
}
