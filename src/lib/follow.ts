// Moving the highlight through a song.
// Auto: the highlight moves at a pace (words per second), starting from the song's usual
// tempo. A short "re-sync" listen jumps it to the line being sung and measures the crowd's pace.
// Tap: it moves only when someone taps a word or uses the buttons/keys.
// Repeat after leader (call and response): each line is sung twice, first by the leader
// (shown with a soft glow) and then by everyone (full highlight).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Song } from './library'
import { phoneticKey } from './script'
import { beatsBetween, findHitSounds, paceFromBeats, paceFromHits, LINE_END_PAUSE, type Hit } from './align'
import type { Turn, WordPass } from './callResponse'

export { MIN_RATE, MAX_RATE, LINE_END_PAUSE } from './align'
export type Mode = 'pace' | 'tap'

interface TurnHit extends Hit {
  turn: Turn
}

export function useFollower(song: Song, mode: Mode, pace: number, playing: boolean, repeat = false) {
  const [cursor, setCursorState] = useState(0)
  const [turn, setTurnState] = useState<Turn>('leader')
  const cur = useRef(0)
  const turnRef = useRef<Turn>('leader')
  const lastStep = useRef(0)
  const recent = useRef<string[]>([])
  const hits = useRef<TurnHit[]>([])
  const passes = useRef<WordPass[]>([])
  const paceRef = useRef(pace)
  const playingRef = useRef(playing)
  const repeatRef = useRef(repeat)
  useEffect(() => {
    paceRef.current = pace
    playingRef.current = playing && mode === 'pace'
    repeatRef.current = repeat
  }, [pace, playing, mode, repeat])

  const setTurn = useCallback((t: Turn) => {
    turnRef.current = t
    setTurnState(t)
  }, [])

  const setCursor = useCallback(
    (i: number) => {
      const v = Math.max(0, Math.min(song.words.length - 1, i))
      cur.current = v
      lastStep.current = performance.now()
      setCursorState(v)
    },
    [song],
  )

  /** Jump (tap, buttons): a line starts with the leader's turn. */
  const jumpTo = useCallback(
    (i: number) => {
      setCursor(i)
      setTurn('leader')
    },
    [setCursor, setTurn],
  )

  useEffect(() => {
    recent.current = []
    hits.current = []
    passes.current = []
    setCursor(0)
    setTurn('leader')
  }, [song, setCursor, setTurn])

  /** Match heard words to the lyrics and move the highlight to them.
   *  `times` (when each word was sung, performance.now() ms) comes from the AI engine. */
  const onHeard = useCallback(
    (raw: string[], times?: number[]) => {
      const words = song.words
      let last: Hit | null = null
      for (let k = 0; k < raw.length; k++) {
        const key = phoneticKey(raw[k])
        if (!key) continue
        recent.current = [...recent.current, key].slice(-8)
        // Line up the last few heard words, as sounds, with the next lines and the refrain.
        const hit = findHitSounds(song, cur.current, recent.current)
        if (hit < 0) continue
        const prevLine = words[cur.current].line
        const line = words[hit].line
        if (repeatRef.current) {
          // Same line again from earlier on: the crowd is repeating it. New line: the leader.
          if (line === prevLine && hit <= cur.current - 2 && turnRef.current === 'leader') setTurn('crowd')
          else if (line !== prevLine) setTurn('leader')
        }
        last = { pos: hit, t: times?.[k] ?? performance.now() }
        hits.current.push({ ...last, turn: turnRef.current })
        passes.current.push({ line, pos: hit })
        // Listening all song: keep only recent history.
        if (hits.current.length > 300) hits.current.splice(0, 100)
        if (passes.current.length > 300) passes.current.splice(0, 100)
        cur.current = hit
      }
      if (!last) return
      // AI results arrive a second or two after the words were sung: move on by the
      // beats the singers have sung since, so the highlight lands where they are now.
      let pos = last.pos
      if (times && playingRef.current) {
        let beats = ((performance.now() - last.t) / 1000) * paceRef.current
        while (pos < words.length - 1) {
          const need = words[pos].lineEnd ? LINE_END_PAUSE : 1
          if (beats < need) break
          if (repeatRef.current && words[pos].lineEnd) break // the turn logic handles line ends
          beats -= need
          pos++
        }
      }
      setCursor(pos)
    },
    [song, setCursor, setTurn],
  )

  /** The tune or the recording says the singers are at word `pos` now. */
  const onPlace = useCallback(
    (pos: number) => {
      if (pos < 0 || pos >= song.words.length) return
      const t = performance.now()
      hits.current.push({ pos, t, turn: turnRef.current })
      passes.current.push({ line: song.words[pos].line, pos })
      if (hits.current.length > 300) hits.current.splice(0, 100)
      if (passes.current.length > 300) passes.current.splice(0, 100)
      // Small differences are just timing wobble: leave the highlight moving smoothly.
      if (Math.abs(pos - cur.current) <= 1) return
      if (repeatRef.current && song.words[pos].line !== song.words[cur.current].line) setTurn('leader')
      setCursor(pos)
    },
    [song, setCursor, setTurn],
  )

  /** Start a fresh measurement (call when a re-sync listen begins). */
  const beginSync = useCallback(() => {
    hits.current = []
    passes.current = []
    recent.current = []
  }, [])

  /** How many heard words matched since beginSync. */
  const syncHits = useCallback(() => hits.current.length, [])

  /** Lines and positions heard since beginSync, in order (for call-and-response detection). */
  const syncPasses = useCallback((last?: number) => (last ? passes.current.slice(-last) : passes.current.slice()), [])

  /** Pace measured since beginSync (or over the last `withinMs` only), in the same units as
   *  `pace`, or null if too little was heard. */
  const measuredPace = useCallback((withinMs?: number): number | null => {
    const since = withinMs ? performance.now() - withinMs : -Infinity
    const hs = hits.current.filter((h) => h.t >= since)
    if (!repeatRef.current) return paceFromHits(song, hs)
    // Each line is sung twice: count beats as if the song were written out with repeats.
    return paceFromBeats(
      hs.map((h) => {
        const w = song.words[h.pos]
        const lw = song.lines[w.line].words
        const lineStart = lw[0].index
        const before = 2 * beatsBetween(song, 0, lineStart)
        const lineBeats = beatsBetween(song, lineStart, lw[lw.length - 1].index + 1)
        return { t: h.t, beat: before + (h.turn === 'crowd' ? lineBeats : 0) + beatsBetween(song, lineStart, h.pos) }
      }),
    )
  }, [song])

  // Pace ticker.
  useEffect(() => {
    if (!playing || mode === 'tap') return
    lastStep.current = performance.now()
    const id = window.setInterval(() => {
      const w = song.words[cur.current]
      const wait = (1000 / pace) * (w?.lineEnd ? LINE_END_PAUSE : 1)
      if (performance.now() - lastStep.current < wait) return
      if (repeat && w.lineEnd) {
        if (turnRef.current === 'leader') {
          // The leader finished the line: everyone sings it now.
          setTurn('crowd')
          setCursor(song.lines[w.line].words[0].index)
          return
        }
        if (cur.current >= song.words.length - 1) return
        setTurn('leader')
        setCursor(cur.current + 1)
        return
      }
      if (cur.current >= song.words.length - 1) return
      setCursor(cur.current + 1)
    }, 50)
    return () => window.clearInterval(id)
  }, [playing, mode, pace, song, setCursor, repeat, setTurn])

  const step = useCallback((d: number) => setCursor(cur.current + d), [setCursor])
  const stepLine = useCallback(
    (d: number) => {
      const lineIdx = song.words[cur.current].line
      if (repeatRef.current && d > 0 && turnRef.current === 'leader') {
        // Next = everyone's turn on this line.
        setTurn('crowd')
        setCursor(song.lines[lineIdx].words[0].index)
        return
      }
      const target = song.lines[Math.max(0, Math.min(song.lines.length - 1, lineIdx + d))]
      jumpTo(target.words[0].index)
    },
    [song, setCursor, setTurn, jumpTo],
  )

  return { cursor, turn, setTurn, onHeard, onPlace, jumpTo, step, stepLine, beginSync, syncHits, syncPasses, measuredPace }
}
