import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount } from '../lib/account'
import { MAX_RATE, MIN_RATE, useFollower, type Mode } from '../lib/follow'
import { useHeard, useHub } from '../lib/hub'
import { ChevronDown, ChevronLeft, ChevronUp, MicIcon, PauseIcon, PlayIcon, RestartIcon, StarIcon, SyncIcon } from '../components/Icons'
import { SONGS_BY_ID, songTitle } from '../lib/library'
import type { Script } from '../lib/script'
import { detectCallResponse } from '../lib/callResponse'
import { SAMPLE_RATE } from '../lib/audio'

export default function SongPage({ id, query }: { id: string; query: URLSearchParams }) {
  const song = SONGS_BY_ID.get(id)
  if (!song) {
    return (
      <section className="songs">
        <p>Song not found. <a href="#/songs">Back to songs</a></p>
      </section>
    )
  }
  return <Karaoke songId={id} startAt={Number(query.get('at') ?? 0)} fromListen={query.get('from') === 'listen'} />
}

function Karaoke({ songId, startAt, fromListen }: { songId: string; startAt: number; fromListen: boolean }) {
  const song = SONGS_BY_ID.get(songId)!
  const { prefs, setSettings, toggleFavorite, addHistory } = useAccount()
  const hub = useHub()
  const [mode, setMode] = useState<Mode>('pace')
  const [playing, setPlaying] = useState(fromListen)
  const [showMeaning, setShowMeaning] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const { script, second, fontScale, tempos } = prefs.settings
  const pace = tempos[song.id] ?? song.tempo
  const repeat = prefs.settings.repeat?.[song.id] ?? !!song.callResponse
  const setRepeat = (on: boolean) => setSettings({ repeat: { ...prefs.settings.repeat, [song.id]: on } })
  const sheet = useRef<HTMLDivElement>(null)

  const f = useFollower(song, mode, pace, playing, repeat)

  const setPace = (v: number) => {
    const r = Math.max(MIN_RATE, Math.min(MAX_RATE, Math.round(v * 100) / 100))
    setSettings({ tempos: { ...tempos, [song.id]: r } })
  }

  useEffect(() => {
    addHistory(song.id)
    if (startAt > 0) f.jumpTo(startAt)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 6000)
    return () => window.clearTimeout(t)
  }, [toast])

  // Re-sync: a short listen that jumps to the line being sung and measures the crowd's speed.
  const startSync = () => {
    if (syncing) {
      hub.stop()
      return
    }
    f.beginSync()
    setToast(null)
    setSyncing(true)
    setMode('pace')
    setPlaying(true)
    // Hint the AI with the lines around where we think the singers are.
    const lang = prefs.settings.listenLang.slice(0, 2) as 'hi' | 'gu' | 'en'
    const near = song.lines
      .slice(Math.max(0, currentLine - 1), currentLine + 5)
      .map((l) => l.words.map((w) => w.text[lang]).join(' '))
      .join(' ')
    // Record the sound too, for the clapping pace and to hear leader and crowd turns.
    hub.listenFor(repeat ? SYNC_REPEAT_MS : SYNC_MS, { prompt: near, tune: true })
  }

  useHeard((w, t) => {
    if (!syncing) return
    f.onHeard(w, t)
    // Enough heard to measure: switch the mic off early (with call and response, listen
    // long enough to hear both the leader and the crowd).
    if (f.syncHits() >= (repeat ? 16 : 10)) hub.stop()
  })

  useEffect(() => {
    if (!syncing || hub.active) return
    setSyncing(false)
    const notes: string[] = []
    const last = hub.lastListen()
    const claps = last?.claps ?? null
    const clapRatio = prefs.settings.clapRatio ?? {}

    // Call and response: same line twice, a solo voice then many voices, the same tune repeated.
    let repeatNow = repeat
    if (last && last.audio.length > SAMPLE_RATE * 3) {
      const cr = detectCallResponse(last.audio, SAMPLE_RATE, f.syncPasses())
      if (cr.likely && !repeat) {
        repeatNow = true
        setRepeat(true)
        notes.push('This sounds like call and response, so "Repeat after leader" is now on.')
      }
      if (repeatNow && cr.turnNow) f.setTurn(cr.turnNow)
    }

    const measured = f.measuredPace()
    if (measured) {
      setPace(measured)
      notes.unshift(`In sync. Speed set to match the singers (${(measured / song.tempo).toFixed(1)}× usual).`)
      // Remember how the words relate to the clapping, to follow the clapping next time.
      if (claps?.perMin) setSettings({ clapRatio: { ...clapRatio, [song.id]: measured / claps.perMin }, tempos: { ...tempos, [song.id]: measured } })
    } else if (claps?.perMin && clapRatio[song.id]) {
      const fromClaps = clapRatio[song.id] * claps.perMin
      setPace(fromClaps)
      notes.unshift(`Speed set from the clapping (${claps.perMin} claps a minute, ${(fromClaps / song.tempo).toFixed(1)}× usual).`)
    } else if (f.syncHits() > 0) {
      notes.unshift('Moved to the line being sung. Speed unchanged: use Slower or Faster if needed.')
    } else {
      notes.unshift(hub.error ? hub.error : "Couldn't hear the words clearly. Try again closer to the singers.")
    }
    if (claps?.perMin && measured) notes.push(`Clapping at about ${claps.perMin} a minute: Jai filtered it out and will use it as a speed hint.`)
    else if (claps && claps.claps >= 4 && !claps.perMin) notes.push('Filtered out the clapping.')
    setToast(notes.join(' '))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncing, hub.active])

  const currentLine = useMemo(
    () => song.lines.find((l) => l.words.some((w) => w.index === f.cursor))?.index ?? 0,
    [song, f.cursor],
  )

  // Keep the current line in the middle of the screen.
  useEffect(() => {
    const el = sheet.current?.querySelector<HTMLElement>(`[data-line="${currentLine}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [currentLine])

  // Keyboard and foot pedal: arrows / Page keys / space.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return
      if (e.key === 'ArrowRight' || e.key === ' ') f.step(1)
      else if (e.key === 'ArrowLeft') f.step(-1)
      else if (e.key === 'ArrowDown' || e.key === 'PageDown') f.stepLine(1)
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') f.stepLine(-1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [f])

  const fav = prefs.favorites.includes(song.id)
  const secondScript: Script | null = second !== 'none' && second !== script ? second : null

  return (
    <section className="karaoke" style={{ ['--scale' as string]: String(fontScale) }}>
      <div className="k-head">
        <a href="#/songs" className="icon-btn back" aria-label="Back to songs"><ChevronLeft /></a>
        <div className="k-title">
          <h1>{songTitle(song, script)}</h1>
          <div className="song-meta">
            {script !== 'en' && <>{song.title.en} · </>}
            {song.kind} · {song.deity} · {song.author}
          </div>
        </div>
        <button className={`icon-btn star ${fav ? 'on' : ''}`} onClick={() => toggleFavorite(song.id)} aria-label={fav ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={fav}>
          <StarIcon on={fav} />
        </button>
      </div>

      <div className="controls">
        <div className="ctl-mode">
          <span className="ctl-label">Move the words</span>
          <div className="seg" role="group" aria-label="How the words move">
            {(['pace', 'tap'] as Mode[]).map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} aria-pressed={mode === m}>
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <span className="ctl-help">{MODE_HELP[mode]}</span>
        </div>

        <div className="ctl-main">
          {mode === 'pace' ? (
            <>
              <button className="big-btn" onClick={() => setPlaying(!playing)}>
                {playing ? <PauseIcon /> : <PlayIcon />}
                {playing ? 'Pause' : 'Play'}
              </button>
              <div className="speed" role="group" aria-label="Speed">
                <button className="round" onClick={() => setPace(pace / 1.1)} aria-label="Slower">−</button>
                <span className="speed-val">
                  <b>{(pace / song.tempo).toFixed(1)}×</b>
                  <small>{Math.abs(pace - song.tempo) < 0.01 ? 'usual speed' : <button className="link" onClick={() => setPace(song.tempo)}>back to usual</button>}</small>
                </span>
                <button className="round" onClick={() => setPace(pace * 1.1)} aria-label="Faster">+</button>
              </div>
              <button className={`big-btn soft sync ${syncing ? 'live' : ''}`} onClick={startSync}>
                {syncing ? <MicIcon /> : <SyncIcon />}
                {syncing ? (hub.secondsLeft > 0 ? `Listening ${hub.secondsLeft}` : 'Checking…') : 'Re-sync'}
              </button>
            </>
          ) : (
            <div className="tap-pair">
              <button className="big-btn soft" onClick={() => f.stepLine(-1)}><ChevronUp />Back</button>
              <button className="big-btn" onClick={() => f.stepLine(1)}>Next line<ChevronDown /></button>
            </div>
          )}
        </div>

        <div className="ctl-tools">
          <div className="seg" role="group" aria-label="Lyrics size">
            <button onClick={() => setSettings({ fontScale: Math.max(0.7, +(fontScale - 0.15).toFixed(2)) })} aria-label="Smaller lyrics">A−</button>
            <button onClick={() => setSettings({ fontScale: Math.min(2.5, +(fontScale + 0.15).toFixed(2)) })} aria-label="Bigger lyrics" className="big-a">A+</button>
          </div>
          <button
            className={`btn toggle ${repeat ? 'on' : ''}`}
            onClick={() => setRepeat(!repeat)}
            aria-pressed={repeat}
            title="For songs where a leader sings each line and everyone repeats it"
          >
            <span className="dot" aria-hidden="true" />Repeat after leader
          </button>
          <button className="btn" onClick={() => f.jumpTo(0)} aria-label="Start over"><RestartIcon /><span>Start over</span></button>
        </div>
      </div>

      {syncing && <p className="notice slim" role="status">Listening for a few seconds to find where the singers are and how fast they're going. The microphone turns off by itself.</p>}
      {toast && <p className="notice slim toast" role="status">{toast}</p>}
      <p className="fine tip">
        Tip: tap any line to move the highlight there. Words drifting? Tap <b>Re-sync</b>.
        {repeat && <> With <b>Repeat after leader</b> on, each line glows softly while the leader sings it, then lights up fully for everyone.</>}
      </p>

      <details className="meaning" open={showMeaning} onToggle={(e) => setShowMeaning((e.target as HTMLDetailsElement).open)}>
        <summary>What this song means</summary>
        <p>{song.meaning}</p>
      </details>

      <div className="sheet" ref={sheet}>
        {song.lines.map((line) => {
          const newStanza = line.index > 0 && song.lines[line.index - 1].stanza !== line.stanza
          const state = line.index < currentLine ? 'past' : line.index === currentLine ? 'now' : 'next'
          const turnCls = repeat && state === 'now' ? `turn-${f.turn}` : ''
          return (
            <div key={line.index} className={`line ${state} ${turnCls} ${line.refrain ? 'refrain' : ''} ${newStanza && line.index ? 'gap' : ''}`} data-line={line.index} onClick={() => f.jumpTo(line.words[0].index)}>
              {turnCls && <div className="turn-badge" aria-live="polite">{f.turn === 'leader' ? 'Leader sings' : 'Everyone repeats'}</div>}
              <div className={`l1 s-${script}`}>
                {line.words.map((w) => (
                  <span
                    key={w.index}
                    className={`w ${w.index < f.cursor ? 'sung' : w.index === f.cursor ? 'cur' : ''}`}
                    onClick={(e) => { e.stopPropagation(); f.jumpTo(w.index) }}
                  >
                    {w.text[script]}
                  </span>
                ))}
              </div>
              {secondScript && (
                <div className={`l2 s-${secondScript}`}>
                  {line.words.map((w) => (
                    <span key={w.index} className={`w ${w.index < f.cursor ? 'sung' : w.index === f.cursor ? 'cur' : ''}`} onClick={(e) => { e.stopPropagation(); f.jumpTo(w.index) }}>
                      {w.text[secondScript]}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        <div className="end-pad" />
      </div>
    </section>
  )
}

const SYNC_MS = 8000
const SYNC_REPEAT_MS = 11000

const MODE_LABEL: Record<Mode, string> = { pace: 'Automatically', tap: 'By tapping' }
const MODE_HELP: Record<Mode, string> = {
  pace: "Words move at this song's usual speed. Adjust it, or Re-sync with the singers.",
  tap: 'Tap any line, or use the buttons or arrow keys.',
}
