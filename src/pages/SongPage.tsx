import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount } from '../lib/account'
import { MAX_RATE, MIN_RATE, useFollower, type Mode } from '../lib/follow'
import { useHeard, useHub } from '../lib/hub'
import { BookIcon, ChevronDown, ChevronLeft, ChevronUp, MicIcon, PauseIcon, PlayIcon, RestartIcon, StarIcon, StopIcon, SyncIcon } from '../components/Icons'
import { SONGS_BY_ID, songTitle } from '../lib/library'
import type { Script } from '../lib/script'
import { detectCallResponse } from '../lib/callResponse'
import { SAMPLE_RATE } from '../lib/audio'
import { useConfig } from '../lib/config'
import { useRefs } from '../lib/refStore'
import { contourOf, followTune, placeInSong, type MelodyRef } from '../lib/melody'
import { fingerprintQuery, matchPrint, printConfident, unpackPrint, type PrintRef } from '../lib/fingerprint'

const SYNC_MS = 8000
const SYNC_REPEAT_MS = 11000
const HOLD_MAX_MS = 30000
const LIVE_MS = 60 * 60 * 1000

export default function SongPage({ id, query }: { id: string; query: URLSearchParams }) {
  const song = SONGS_BY_ID.get(id)
  if (!song) {
    return (
      <section className="songs">
        <p>Song not found. <a href="#/songs">Back to songs</a></p>
      </section>
    )
  }
  return (
    <Karaoke
      songId={id}
      startAt={Number(query.get('at') ?? 0)}
      fromListen={query.get('from') === 'listen'}
      foundBy={query.get('by')}
      held={query.get('held') === '1'}
    />
  )
}

const FOUND_BY: Record<string, string> = {
  words: 'found by its words',
  tune: 'found by its tune',
  both: 'found by its words and tune',
  recording: 'found the recording being played',
}

function Karaoke({ songId, startAt, fromListen, foundBy, held }: { songId: string; startAt: number; fromListen: boolean; foundBy: string | null; held: boolean }) {
  const song = SONGS_BY_ID.get(songId)!
  const { prefs, setSettings, toggleFavorite, addHistory } = useAccount()
  const hub = useHub()
  const { listenMode } = useConfig()
  const [mode, setMode] = useState<Mode>('pace')
  const [playing, setPlaying] = useState(fromListen)
  const [showMeaning, setShowMeaning] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  // Straight from the Listen screen: say Success where the instructions were.
  const [success, setSuccess] = useState<string | null>(() =>
    foundBy && FOUND_BY[foundBy] ? `Success, ${FOUND_BY[foundBy]}.${held ? ' You can let go now.' : ''}` : null,
  )
  useEffect(() => {
    if (!success) return
    const t = window.setTimeout(() => setSuccess(null), 4000)
    return () => window.clearTimeout(t)
  }, [success])
  const { script, second, fontScale, tempos } = prefs.settings
  const pace = tempos[song.id] ?? song.tempo
  const repeat = prefs.settings.repeat?.[song.id] ?? !!song.callResponse
  const setRepeat = (on: boolean) => setSettings({ repeat: { ...prefs.settings.repeat, [song.id]: on } })
  const sheet = useRef<HTMLDivElement>(null)
  const holding = useRef(false)

  const f = useFollower(song, mode, pace, playing, repeat)
  // Listening all song: the microphone stays on and keeps the highlight with the singers.
  const live = listenMode === 'continuous' && hub.listening && !syncing

  const setPace = (v: number) => {
    const r = Math.max(MIN_RATE, Math.min(MAX_RATE, Math.round(v * 100) / 100))
    setSettings({ tempos: { ...tempos, [song.id]: r } })
  }

  useEffect(() => {
    addHistory(song.id)
    if (startAt > 0) f.jumpTo(startAt)
    if (fromListen && listenMode === 'continuous') f.beginSync()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id])

  // Leaving the song turns the microphone off (checked a moment later, so React's
  // development double-mount doesn't count as leaving).
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.setTimeout(() => !mounted.current && hub.stop(), 0)
    }
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 7000)
    return () => window.clearTimeout(t)
  }, [toast])

  const currentLine = useMemo(() => song.words[f.cursor]?.line ?? 0, [song, f.cursor])

  /** Hint for the paid AI engine (if on): the lines around where we think the singers are. */
  const nearText = () => {
    const lang = prefs.settings.listenLang.slice(0, 2) as 'hi' | 'gu' | 'en'
    return song.lines
      .slice(Math.max(0, currentLine - 1), currentLine + 5)
      .map((l) => l.words.map((w) => w.text[lang]).join(' '))
      .join(' ')
  }

  // Re-sync: a short listen that jumps to the line being sung and measures the crowd's speed.
  const startSync = (ms: number) => {
    f.beginSync()
    setToast(null)
    setSyncing(true)
    setMode('pace')
    setPlaying(true)
    hub.listenFor(ms, { prompt: nearText() })
  }
  const startLive = () => {
    f.beginSync()
    setToast(null)
    setMode('pace')
    setPlaying(true)
    hub.listenFor(LIVE_MS, { prompt: nearText() })
  }

  useHeard((w, t) => {
    if (!syncing && !live) return
    f.onHeard(w, t)
    // Tap re-sync: enough heard to measure, so switch the mic off early (with call and
    // response, listen long enough to hear both the leader and the crowd).
    if (syncing && listenMode === 'tap' && f.syncHits() >= (repeat ? 16 : 10)) hub.stop()
  })

  // After a re-sync listen ends: speed, call and response, clapping.
  useEffect(() => {
    if (!syncing || hub.active) return
    setSyncing(false)
    const notes: string[] = []
    const last = hub.lastListen()
    const claps = last?.claps ?? null
    const clapRatio = prefs.settings.clapRatio ?? {}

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
      notes.unshift(`In sync. Speed set to match the singers (${(measured / song.tempo).toFixed(1)}× usual).`)
      setSettings({
        tempos: { ...tempos, [song.id]: measured },
        // Remember how the words relate to the clapping, to follow the clapping next time.
        ...(claps?.perMin ? { clapRatio: { ...clapRatio, [song.id]: measured / claps.perMin } } : {}),
      })
    } else if (claps?.perMin && clapRatio[song.id]) {
      const fromClaps = clapRatio[song.id] * claps.perMin
      setPace(fromClaps)
      notes.unshift(`Speed set from the clapping (${claps.perMin} claps a minute).`)
    } else if (f.syncHits() > 0) {
      notes.unshift('Moved to the line being sung. Speed unchanged: use − or + if needed.')
    } else {
      notes.unshift(hub.error ? hub.error : "Couldn't hear the words clearly. Try again closer to the singers.")
    }
    if (claps && claps.claps >= 4) notes.push('Clapping filtered out.')
    setToast(notes.join(' '))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncing, hub.active])

  // Listening all song: every few seconds, match the singers' speed (from the words, or
  // the clapping when the words aren't clear) and notice call and response.
  const liveTick = useRef(0)
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => {
      liveTick.current++
      const measured = f.measuredPace(20000)
      const claps = hub.clapStats()
      const ratio = prefs.settings.clapRatio?.[song.id]
      if (measured) {
        // Move halfway towards the measured speed each time, so it settles smoothly.
        if (Math.abs(measured / pace - 1) > 0.05) setPace(pace + (measured - pace) * 0.5)
        if (claps?.perMin) setSettings({ clapRatio: { ...prefs.settings.clapRatio, [song.id]: measured / claps.perMin } })
      } else if (claps?.perMin && ratio) {
        const target = ratio * claps.perMin
        if (Math.abs(target / pace - 1) > 0.05) setPace(pace + (target - pace) * 0.5)
      }
      if (liveTick.current % 3 === 0) {
        const audio = hub.tuneAudio()
        if (audio && audio.length > SAMPLE_RATE * 8) {
          const cr = detectCallResponse(audio.slice(-SAMPLE_RATE * 16), SAMPLE_RATE, f.syncPasses(30))
          if (cr.likely && !repeat) {
            setRepeat(true)
            setToast('This sounds like call and response, so "Repeat after leader" is now on.')
          }
          if (repeat && cr.turnNow) f.setTurn(cr.turnNow)
        }
      }
    }, 4000)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, pace, repeat, song.id])

  // While listening: follow the tune (and any recording being played) using this song's
  // reference recordings, which say exactly when each line is sung.
  const allRefs = useRefs()
  const songRefs = useMemo(() => allRefs.filter((r) => r.songId === song.id), [allRefs, song.id])
  const songPrints = useMemo<PrintRef[]>(
    () => songRefs.filter((r) => r.print?.length && r.marks?.length).map((r) => ({ id: r.id, songId: r.songId, seconds: r.seconds, print: unpackPrint(r.print!) })),
    [songRefs],
  )
  const lastPlace = useRef<{ ref: MelodyRef; t: number; at: number } | null>(null)
  useEffect(() => {
    if (!(syncing || live) || !songRefs.some((r) => r.marks?.length)) return
    lastPlace.current = null
    const id = window.setInterval(() => {
      const audio = hub.tuneAudio()
      if (!audio || audio.length < SAMPLE_RATE * 4) return
      // A known recording on the speakers: exact.
      if (songPrints.length) {
        const pm = matchPrint(fingerprintQuery(audio.slice(-SAMPLE_RATE * 8), SAMPLE_RATE), songPrints)
        if (pm.length && printConfident(pm)) {
          const ref = songRefs.find((r) => r.id === pm[0].ref.id)!
          const t = pm[0].at * ref.seconds
          lastPlace.current = { ref, t, at: performance.now() }
          f.onPlace(placeInSong(song, ref, t))
          return
        }
      }
      // Live singing: line up the tune, near where it was last time.
      const lp = lastPlace.current
      const place = followTune(contourOf(audio.slice(-SAMPLE_RATE * 12), SAMPLE_RATE), songRefs, (ref) =>
        lp && lp.ref.id === ref.id ? lp.t + (performance.now() - lp.at) / 1000 : null,
      )
      if (!place) return
      lastPlace.current = { ref: place.ref, t: place.t, at: performance.now() }
      f.onPlace(placeInSong(song, place.ref, place.t))
    }, 2500)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncing, live, songRefs, songPrints, song])

  // Listening all song: switch off a little after the last line.
  useEffect(() => {
    if (!live || f.cursor < song.words.length - 1) return
    const t = window.setTimeout(() => {
      hub.stop()
      setToast('Song finished. Microphone off.')
    }, 12000)
    return () => window.clearTimeout(t)
  }, [live, f.cursor, song, hub])

  // Keep the current line in the middle of the screen.
  useEffect(() => {
    const el = sheet.current?.querySelector<HTMLElement>(`[data-line="${currentLine}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [currentLine])

  // Keyboard and foot pedal: arrows / Page keys / space.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') return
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

  // The listen button in the dock, by the admin's listening mode.
  let listenBtn
  if (listenMode === 'continuous') {
    listenBtn = live ? (
      <button className="dock-btn live" onClick={() => hub.stop()}>
        <StopIcon />
        <span>Stop</span>
      </button>
    ) : (
      <button className="dock-btn" onClick={startLive}>
        <MicIcon />
        <span>Listen along</span>
      </button>
    )
  } else if (listenMode === 'hold') {
    const down = (e: React.PointerEvent) => {
      e.preventDefault()
      ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
      holding.current = true
      startSync(HOLD_MAX_MS)
    }
    const up = () => {
      if (!holding.current) return
      holding.current = false
      hub.stop()
    }
    listenBtn = (
      <button
        className={`dock-btn hold ${syncing ? 'live' : ''}`}
        onPointerDown={down}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
            e.preventDefault()
            holding.current = true
            startSync(HOLD_MAX_MS)
          }
        }}
        onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && up()}
      >
        {syncing ? <MicIcon /> : <SyncIcon />}
        <span>{syncing ? 'Listening' : 'Hold to re-sync'}</span>
      </button>
    )
  } else {
    listenBtn = (
      <button className={`dock-btn ${syncing ? 'live' : ''}`} onClick={() => (syncing ? hub.stop() : startSync(repeat ? SYNC_REPEAT_MS : SYNC_MS))}>
        {syncing ? <MicIcon /> : <SyncIcon />}
        <span>{syncing ? (hub.secondsLeft > 0 ? `Listening ${hub.secondsLeft}` : 'Checking…') : 'Re-sync'}</span>
      </button>
    )
  }

  return (
    <section className="karaoke" style={{ ['--scale' as string]: String(fontScale) }}>
      <header className="k-head">
        <a href="#/songs" className="icon-btn back" aria-label="Back to songs"><ChevronLeft /></a>
        <div className="k-title">
          <h1>{songTitle(song, script)}</h1>
          <p className="song-meta">
            {script !== 'en' && <>{song.title.en} · </>}
            {song.deity} {song.kind.toLowerCase()}
          </p>
        </div>
        <button className={`icon-btn star ${fav ? 'on' : ''}`} onClick={() => toggleFavorite(song.id)} aria-label={fav ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={fav}>
          <StarIcon on={fav} />
        </button>
      </header>

      <div className="k-tools">
        <div className="seg" role="group" aria-label="How the words move">
          {(['pace', 'tap'] as Mode[]).map((m) => (
            <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} aria-pressed={mode === m}>
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        <button className={`chip ${repeat ? 'on' : ''}`} onClick={() => setRepeat(!repeat)} aria-pressed={repeat} title="For songs where a leader sings each line and everyone repeats it">
          <span className="dot" aria-hidden="true" />Repeat after leader
        </button>
        <button className={`chip ${showMeaning ? 'on' : ''}`} onClick={() => setShowMeaning(!showMeaning)} aria-pressed={showMeaning}>
          <BookIcon />Meaning
        </button>
        <span className="k-tools-end">
          <button className="chip icon" onClick={() => setSettings({ fontScale: Math.max(0.7, +(fontScale - 0.15).toFixed(2)) })} aria-label="Smaller lyrics">A−</button>
          <button className="chip icon big-a" onClick={() => setSettings({ fontScale: Math.min(2.5, +(fontScale + 0.15).toFixed(2)) })} aria-label="Bigger lyrics">A+</button>
          <button className="chip icon" onClick={() => f.jumpTo(0)} aria-label="Start over" title="Start over"><RestartIcon /></button>
        </span>
      </div>

      {showMeaning && <p className="meaning">{song.meaning}</p>}

      <div className="sheet" ref={sheet}>
        {song.lines.map((line) => {
          const newStanza = line.index > 0 && song.lines[line.index - 1].stanza !== line.stanza
          const state = line.index < currentLine ? 'past' : line.index === currentLine ? 'now' : 'next'
          const turnCls = repeat && state === 'now' ? `turn-${f.turn}` : ''
          return (
            <div key={line.index} className={`line ${state} ${turnCls} ${line.refrain ? 'refrain' : ''} ${newStanza ? 'gap' : ''}`} data-line={line.index} onClick={() => f.jumpTo(line.words[0].index)}>
              {turnCls && <div className="turn-badge">{f.turn === 'leader' ? 'Leader sings' : 'Everyone repeats'}</div>}
              <div className={`l1 s-${script}`}>
                {line.words.map((w) => (
                  <span key={w.index} className={`w ${w.index < f.cursor ? 'sung' : w.index === f.cursor ? 'cur' : ''}`} onClick={(e) => { e.stopPropagation(); f.jumpTo(w.index) }}>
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

      <div className="dock" role="toolbar" aria-label="Sing-along controls">
        {(success || toast || syncing || live) && (
          <p className={`dock-note ${success ? 'success' : !toast && (live || syncing) ? 'listening' : ''}`} role="status">
            {success ?? toast ??
              (live
                ? 'Listening along · speed adjusts by itself'
                : listenMode === 'hold'
                  ? 'Listening · let go when done'
                  : 'Listening for a few seconds')}
          </p>
        )}
        <div className="dock-row">
          {mode === 'pace' ? (
            <>
              <div className="speed" role="group" aria-label="Speed">
                <button className="round" onClick={() => setPace(pace / 1.1)} aria-label="Slower">−</button>
                <button className="speed-val" onClick={() => setPace(song.tempo)} title="Back to usual speed">
                  <b>{(pace / song.tempo).toFixed(1)}×</b>
                  <small>{Math.abs(pace - song.tempo) < 0.01 ? 'usual' : 'reset'}</small>
                </button>
                <button className="round" onClick={() => setPace(pace * 1.1)} aria-label="Faster">+</button>
              </div>
              <button className="play" onClick={() => setPlaying(!playing)} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <PauseIcon /> : <PlayIcon />}
              </button>
              {listenBtn}
            </>
          ) : (
            <>
              <button className="dock-btn" onClick={() => f.stepLine(-1)}><ChevronUp /><span>Back</span></button>
              <button className="play wide" onClick={() => f.stepLine(1)}>
                <span>Next line</span>
                <ChevronDown />
              </button>
              {listenBtn}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

const MODE_LABEL: Record<Mode, string> = { pace: 'Auto', tap: 'By tapping' }
