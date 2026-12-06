// Test lab: try Jai's listening on your own temple recordings.
// Upload (or record) audio → AI noise cleanup → Whisper in 10-second pieces →
// which song, which lines, and how fast the crowd sang.
import { useEffect, useRef, useState } from 'react'
import { useAccount } from '../lib/account'
import { processFile, recordMic, SAMPLE_RATE, toWav, type ClapStats } from '../lib/audio'
import { detectCallResponse, type CallResponseResult } from '../lib/callResponse'
import { cloudAsrConfigured, promptFor, transcribe, type AsrLang } from '../lib/asr'
import { findHit, paceFromHits, type Hit } from '../lib/align'
import { songTitle, type Song } from '../lib/library'
import { identify } from '../lib/match'
import { phoneticKey } from '../lib/script'
import { contourOf, matchMelody, melodyConfident, melodyLikely, type MelodyMatch } from '../lib/melody'
import { useRefs } from '../lib/refStore'
import { SONGS_BY_ID } from '../lib/library'

const PIECE_S = 10 // Whisper bills at least 10 s per request, so 10 s pieces waste nothing
const MAX_S = 180
const PRICE_PER_HOUR = 0.04 // Groq whisper-large-v3-turbo, Dec 2026

interface Piece { from: number; text: string; song?: string; line?: string; error?: string }

export default function LabPage() {
  const { prefs, setSettings } = useAccount()
  const script = prefs.settings.script
  const [file, setFile] = useState<Blob | null>(null)
  const [fileName, setFileName] = useState('')
  const [clean, setClean] = useState(true)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [urls, setUrls] = useState<{ original: string; raw: string; cleaned: string } | null>(null)
  const [sound, setSound] = useState<{ claps: ClapStats | null; cr: CallResponseResult; seconds: number } | null>(null)
  const [pieces, setPieces] = useState<Piece[]>([])
  const [result, setResult] = useState<{ song: Song; matched: number; heard: number; pace: number | null; seconds: number } | null>(null)
  const [recording, setRecording] = useState(0)
  const stopRec = useRef<(() => void) | null>(null)
  const lang = prefs.settings.listenLang.slice(0, 2) as AsrLang
  const refs = useRefs()
  const [tune, setTune] = useState<MelodyMatch[] | null>(null)

  useEffect(() => () => {
    if (urls) {
      URL.revokeObjectURL(urls.raw)
      URL.revokeObjectURL(urls.cleaned)
    }
  }, [urls])

  const record = async () => {
    if (recording) {
      stopRec.current?.()
      return
    }
    try {
      const r = await recordMic(false)
      const started = Date.now()
      setRecording(20)
      const tick = window.setInterval(() => setRecording(Math.max(1, 20 - Math.floor((Date.now() - started) / 1000))), 250)
      const done = () => {
        window.clearInterval(tick)
        window.clearTimeout(limit)
        const samples = r.samples()
        r.stop()
        setRecording(0)
        setFile(toWav(samples))
        setFileName(`Recording (${(samples.length / SAMPLE_RATE).toFixed(0)} s)`)
      }
      const limit = window.setTimeout(done, 20000)
      stopRec.current = done
    } catch (e) {
      setStatus(`Could not record: ${(e as Error).message}`)
    }
  }

  const analyse = async () => {
    if (!file) return
    setBusy(true)
    setPieces([])
    setResult(null)
    setTune(null)
    setSound(null)
    try {
      setStatus(clean ? 'Cleaning up the audio with AI…' : 'Reading the audio…')
      const { raw, cleaned, original, clapStats } = await processFile(file, clean, MAX_S)
      setUrls({ original: URL.createObjectURL(toWav(original)), raw: URL.createObjectURL(toWav(raw)), cleaned: URL.createObjectURL(toWav(cleaned)) })
      setStatus('Listening for clapping and for a leader and crowd taking turns…')
      await new Promise((r) => setTimeout(r, 0))
      setSound({ claps: clapStats, cr: detectCallResponse(raw, SAMPLE_RATE), seconds: raw.length / SAMPLE_RATE })
      const seconds = cleaned.length / SAMPLE_RATE
      if (refs.length) {
        setStatus('Matching the tune…')
        // Use the middle 15 seconds, like a person joining partway through.
        const mid = Math.max(0, Math.floor(raw.length / 2 - SAMPLE_RATE * 7.5))
        setTune(matchMelody(contourOf(raw.slice(mid, mid + SAMPLE_RATE * 15), SAMPLE_RATE), refs).slice(0, 3))
      }
      if (!cloudAsrConfigured) {
        setStatus(
          refs.length
            ? 'Done. Word matching needs Jai AI to be connected; the tune result is below.'
            : 'Noise cleanup done. Word matching needs Jai AI to be connected, and tune matching needs reference recordings.',
        )
        return
      }
      // Pass 1: transcribe each 10 s piece with the general lyrics hint.
      const all: { word: string; t: number }[] = []
      const out: Piece[] = []
      for (let from = 0; from < seconds; from += PIECE_S) {
        setStatus(`Listening with AI… ${Math.min(Math.round(from + PIECE_S), Math.round(seconds))} of ${Math.round(seconds)} s`)
        const clip = cleaned.slice(Math.floor(from * SAMPLE_RATE), Math.floor((from + PIECE_S) * SAMPLE_RATE))
        try {
          const t = await transcribe(clip, lang, promptFor(lang))
          const words = t.words.length ? t.words : t.text.split(/\s+/).filter(Boolean).map((w, i, a) => ({ word: w, start: (i / a.length) * PIECE_S, end: 0 }))
          words.forEach((w) => all.push({ word: w.word, t: (from + w.start) * 1000 }))
          const c = identify(words.map((w) => phoneticKey(w.word)))[0]
          out.push({ from, text: t.text, song: c && c.score > 0 ? songTitle(c.song, script) : undefined, line: c && c.score > 0 ? lineText(c.song, c.position, script) : undefined })
        } catch (e) {
          out.push({ from, text: '', error: (e as Error).message })
        }
        setPieces([...out])
      }
      // Pass 2: which song overall, then line up every heard word with its lyrics.
      const keys = all.map((w) => phoneticKey(w.word))
      const best = identify(keys)[0]
      if (!best || best.score <= 0) {
        setStatus('Done. Jai could not match this recording to one of the 10 songs.')
        return
      }
      const hits: Hit[] = []
      let cursor = best.position
      const recent: string[] = []
      for (let i = 0; i < all.length; i++) {
        if (!keys[i]) continue
        recent.push(keys[i])
        const pos = findHit(best.song, cursor, keys[i], recent.slice(-4))
        if (pos >= 0) {
          hits.push({ pos, t: all[i].t })
          cursor = pos
        }
      }
      setResult({ song: best.song, matched: hits.length, heard: all.length, pace: paceFromHits(best.song, hits), seconds })
      setStatus('Done.')
    } catch (e) {
      setStatus(`Could not process this recording: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const aiSeconds = (s: number) => Math.ceil(s / PIECE_S) * PIECE_S

  return (
    <section className="lab">
      <h2>Test lab</h2>
      <p className="lead">Try Jai's listening on a recording from your temple. Jai cleans up the sound, listens in 10-second pieces, and shows which song and lines it heard and how fast people sang.</p>

      <div className="card form">
        <label>
          Recording (up to 3 minutes; MP3, M4A, WAV and most phone recordings work)
          <input
            type="file"
            accept="audio/*,video/*"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) {
                setFile(f)
                setFileName(f.name)
              }
            }}
          />
        </label>
        <div className="row">
          <button type="button" className={`btn ${recording ? 'live' : ''}`} onClick={record}>
            {recording ? `Recording… ${recording} s (tap to stop)` : 'Or record 20 seconds here'}
          </button>
        </div>
        {fileName && <p className="fine">Selected: {fileName}</p>}
        <label className="check">
          <input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} /> AI noise cleanup (removes harmonium drone, dholak, bells and chatter)
        </label>
        <label className="check-row">
          Singing in
          <select value={prefs.settings.listenLang} onChange={(e) => setSettings({ listenLang: e.target.value as typeof prefs.settings.listenLang })}>
            <option value="hi-IN">Hindi</option>
            <option value="gu-IN">Gujarati</option>
            <option value="en-IN">English</option>
          </select>
        </label>
        <button type="button" className="btn primary" disabled={!file || busy} onClick={analyse}>
          {busy ? 'Working…' : 'Analyse recording'}
        </button>
        {!cloudAsrConfigured && (
          <p className="notice slim">Jai AI isn't connected in this version, so the lab can only show the noise cleanup. Song matching turns on once the listening server is set up.</p>
        )}
        {status && <p className="fine" role="status">{status}</p>}
      </div>

      {urls && (
        <div className="card">
          <h2>Before and after cleanup</h2>
          <div className="players">
            <label>Original<audio controls src={urls.original} /></label>
            <label>Clapping filtered<audio controls src={urls.raw} /></label>
            {clean && <label>Clapping filtered + AI cleanup<audio controls src={urls.cleaned} /></label>}
          </div>
        </div>
      )}

      {sound && (
        <div className="card">
          <h2>Clapping and turns</h2>
          <div className="stats">
            <div><small>Claps found and filtered</small><b>{sound.claps?.claps ?? 0}</b></div>
            <div><small>Clapping pace</small><b>{sound.claps?.perMin ? `${sound.claps.perMin} a minute` : sound.claps && sound.claps.claps >= 4 ? 'not steady' : '—'}</b></div>
            <div><small>Clap strength</small><b>{sound.claps && sound.claps.claps ? `${sound.claps.strengthDb} dB over the singing` : '—'}</b></div>
            <div><small>Call and response</small><b>{sound.cr.likely ? 'Yes, likely' : 'Not heard'}</b></div>
          </div>
          {sound.cr.clues.length > 0 && <p className="fine">Clues: {sound.cr.clues.join('; ')}.</p>}
          {sound.cr.turns.segments.length > 0 && sound.cr.likely && (
            <div className="turn-bar" aria-label="Who was singing when">
              {sound.cr.turns.segments.map((g, i) => (
                <span
                  key={i}
                  className={g.turn}
                  style={{ left: `${(g.from / sound.seconds) * 100}%`, width: `${((g.to - g.from) / sound.seconds) * 100}%` }}
                  title={`${g.turn === 'leader' ? 'Leader' : 'Everyone'} ${fmt(g.from)}–${fmt(g.to)}`}
                />
              ))}
            </div>
          )}
          {sound.cr.likely && <p className="fine"><span className="key leader" /> leader <span className="key crowd" /> everyone</p>}
        </div>
      )}

      {tune && (
        <div className="card">
          <h2>By tune</h2>
          {tune.length ? (
            <>
              <p className="lead">
                {melodyConfident(tune) ? 'Confident: ' : melodyLikely(tune) ? 'Likely: ' : 'Not sure. Closest: '}
                <b>{songTitle(SONGS_BY_ID.get(tune[0].songId)!, script)}</b>
              </p>
              <ul className="plain">
                {tune.map((t) => (
                  <li key={t.songId} className="fine">
                    {SONGS_BY_ID.get(t.songId)?.title.en}: off by {t.cost.toFixed(2)} semitones on average (matched reference “{t.ref.name}”)
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="fine">Not enough clear singing to follow the tune.</p>
          )}
        </div>
      )}

      {result && (
        <div className="card">
          <h2>Result</h2>
          <div className="stats">
            <div><small>Song</small><b>{songTitle(result.song, script)}</b></div>
            <div><small>Words matched to lyrics</small><b>{result.matched} of {result.heard}</b></div>
            <div>
              <small>Crowd speed</small>
              <b>{result.pace ? `${(result.pace / result.song.tempo).toFixed(2)}× usual` : 'not enough heard'}</b>
            </div>
            <div><small>AI time used</small><b>{aiSeconds(result.seconds)} s ≈ ${((aiSeconds(result.seconds) / 3600) * PRICE_PER_HOUR).toFixed(4)}</b></div>
          </div>
          {result.pace && (
            <button className="btn" onClick={() => setSettings({ tempos: { ...prefs.settings.tempos, [result.song.id]: result.pace! } })}>
              Use this speed for {result.song.title.en}
            </button>
          )}
        </div>
      )}

      {pieces.length > 0 && (
        <div className="card">
          <h2>What Jai heard</h2>
          <ul className="plain pieces">
            {pieces.map((p) => (
              <li key={p.from}>
                <span className="time">{fmt(p.from)}</span>
                <span>
                  {p.error ? <em>{p.error}</em> : p.text || <em>(nothing clear)</em>}
                  {p.song && <span className="fine"><br />→ {p.song}: “{p.line}”</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function lineText(song: Song, pos: number, script: 'hi' | 'gu' | 'en'): string {
  const line = song.lines.find((l) => l.words.some((w) => w.index === pos)) ?? song.lines[0]
  return line.words.map((w) => w.text[script]).join(' ')
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
