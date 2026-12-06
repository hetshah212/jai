// Lining up heard words with a song's lyrics. Shared by live re-sync and the Test lab.
import type { Song } from './library'
import { keysMatch } from './script'
import { align, heardSounds, perfect, songSounds } from './phonetic'

export const LINE_END_PAUSE = 1.8 // a line's last word is held this many beats
export const MIN_RATE = 0.4
export const MAX_RATE = 3
const LOOK_AHEAD = 14

export interface Hit { pos: number; t: number }

/** Where in the song does this heard word (phonetic key) belong, given the highlight is at `cursor`?
 *  Looks a little ahead first; if not found, looks for the last two heard words in sequence anywhere. */
export function findHit(song: Song, cursor: number, key: string, recent: string[], sameLineBack = false): number {
  const words = song.words
  const from = Math.max(0, cursor - 2)
  for (let j = from; j < Math.min(words.length, from + LOOK_AHEAD); j++) {
    if (keysMatch(words[j].key, key)) return j
  }
  // Call and response: the crowd starts the line again after the leader.
  if (sameLineBack && words[cursor]) {
    const line = words[cursor].line
    for (let j = from - 1; j >= 0 && words[j].line === line; j--) if (keysMatch(words[j].key, key)) return j
  }
  if (recent.length >= 2) {
    const [a, b] = recent.slice(-2)
    if (a.length >= 3 && b.length >= 3) {
      const found: number[] = []
      for (let j = 0; j < words.length - 1; j++) {
        if (keysMatch(words[j].key, a) && keysMatch(words[j + 1].key, b)) found.push(j + 1)
      }
      if (found.length) return found.reduce((best, j) => (Math.abs(j - cursor) < Math.abs(best - cursor) ? j : best))
    }
  }
  return -1
}

/** Beats between two word positions (a line's last word counts LINE_END_PAUSE). */
export function beatsBetween(song: Song, a: number, b: number): number {
  let beats = 0
  for (let i = a; i < b; i++) beats += song.words[i].lineEnd ? LINE_END_PAUSE : 1
  return beats
}

/** Singing pace (beats per second) from matched words, or null if too little was matched.
 *  Uses a least-squares fit over all in-order hits, so one mistimed word doesn't skew it. */
export function paceFromHits(song: Song, hits: Hit[]): number | null {
  const seq: Hit[] = []
  for (const h of hits) if (!seq.length || h.pos > seq[seq.length - 1].pos) seq.push(h)
  if (seq.length < 3) return null
  return paceFromBeats(seq.map((h) => ({ t: h.t, beat: beatsBetween(song, 0, h.pos) })))
}

/** Pace from (time, beat) points; beats can include repeated lines (call and response). */
export function paceFromBeats(points: { t: number; beat: number }[]): number | null {
  const seq: { t: number; beat: number }[] = []
  for (const p of points) if (!seq.length || p.beat > seq[seq.length - 1].beat) seq.push(p)
  if (seq.length < 3) return null
  const t0 = seq[0].t
  const xs = seq.map((h) => (h.t - t0) / 1000)
  const ys = seq.map((h) => h.beat - seq[0].beat)
  const span = xs[xs.length - 1]
  if (span < 1.5) return null
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length
  const my = ys.reduce((a, b) => a + b, 0) / ys.length
  let num = 0
  let den = 0
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my)
    den += (xs[i] - mx) ** 2
  }
  if (den <= 0) return null
  const r = num / den
  return Math.max(MIN_RATE, Math.min(MAX_RATE, Math.round(r * 100) / 100))
}

/** Where are the singers now, from the last few heard words (phonetic keys, oldest first)?
 *  Lines up their sounds with the song (phonetic.ts), preferring the next few lines after the
 *  highlight and the refrain, which can come back at any time. Returns -1 if unsure. */
export function findHitSounds(song: Song, cursor: number, keys: string[]): number {
  const q = heardSounds(keys.filter(Boolean).slice(-6), 26)
  if (q.length < 5) return -1
  const words = song.words
  const near = (w: number) => {
    const d = w - cursor
    if (d >= -8 && d <= 28) return 0
    const far = d < 0 ? -d - 8 : d - 28
    const refrain = song.lines[words[w].line]?.refrain
    return -Math.min(refrain ? 2 : 6, far * (refrain ? 0.05 : 0.2))
  }
  const a = align(q, songSounds(song), 0, undefined, near)
  if (a.end < 0 || a.score < Math.max(9, perfect(q) * 0.45)) return -1
  return a.end
}
