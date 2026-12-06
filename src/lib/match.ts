// Song identification from heard words.
// Singing is matched by words, not audio fingerprints: every song's words are
// reduced to phonetic keys, and heard words are scored against them.
import { SONGS, type Song } from './library'
import { keysMatch } from './script'
import { align, heardSounds, perfect, songSounds } from './phonetic'

interface SongIndex {
  song: Song
  vocab: Map<string, number[]> // key -> word positions
}

const INDEX: SongIndex[] = SONGS.map((song) => {
  const vocab = new Map<string, number[]>()
  for (const w of song.words) {
    if (!w.key) continue
    const list = vocab.get(w.key) ?? []
    list.push(w.index)
    vocab.set(w.key, list)
  }
  return { song, vocab }
})

// Inverse document frequency: rare words ("jagdish") count more than common ones ("ram", "jai").
const DF = new Map<string, number>()
for (const { vocab } of INDEX) for (const k of vocab.keys()) DF.set(k, (DF.get(k) ?? 0) + 1)
const N = INDEX.length

function positionsFor(idx: SongIndex, key: string): { positions: number[]; weight: number } {
  if (!key) return { positions: [], weight: 0 }
  const exact = idx.vocab.get(key)
  if (exact) return { positions: exact, weight: Math.log(1 + N / (DF.get(key) ?? 1)) }
  if (key.length < 3) return { positions: [], weight: 0 }
  const positions: number[] = []
  let df = N
  for (const [k, pos] of idx.vocab) {
    if (keysMatch(k, key)) {
      positions.push(...pos)
      df = Math.min(df, DF.get(k) ?? 1)
    }
  }
  positions.sort((a, b) => a - b)
  return { positions, weight: positions.length ? 0.7 * Math.log(1 + N / df) : 0 }
}

export interface Candidate {
  song: Song
  score: number
  matched: number
  /** Best guess of the word being sung right now (song word index). */
  position: number
}

/** Rank songs for a run of heard phonetic keys (oldest first). */
export function identify(heardKeys: string[]): Candidate[] {
  const keys = heardKeys.filter(Boolean).slice(-40)
  const out: Candidate[] = []
  for (const idx of INDEX) {
    let score = 0
    let matched = 0
    let position = -1
    let prev: number[] = []
    keys.forEach((k) => {
      const { positions, weight } = positionsFor(idx, k)
      if (positions.length) {
        score += weight
        matched++
        // Sequence bonus: this word follows a previous heard word in the lyrics.
        const follows = positions.filter((p) => prev.some((q) => p - q >= 1 && p - q <= 3))
        if (follows.length) {
          score += 1.5
          position = follows[0]
        } else if (position < 0 || positions.length === 1) {
          position = positions[0]
        }
      }
      prev = positions
    })
    out.push({ song: idx.song, score, matched, position: Math.max(position, 0) })
  }
  return out.sort((a, b) => b.score - a.score)
}

/** Is the top candidate clearly ahead? */
export function isConfident(c: Candidate[]): boolean {
  if (!c.length) return false
  const [a, b] = c
  return a.score >= 5 && a.matched >= 3 && (!b || a.score >= b.score * 1.5)
}

/** Rank songs by lining up the heard sounds with each song's sounds (see phonetic.ts).
 *  Copes with words run together, split or misheard better than word-by-word matching. */
export function identifySounds(heardKeys: string[]): (Candidate & { sure: number })[] {
  const q = heardSounds(heardKeys.filter(Boolean), 40)
  const out = INDEX.map(({ song }) => {
    const a = align(q, songSounds(song))
    return { song, score: a.score, matched: 0, position: Math.max(0, a.end), sure: q.length ? a.score / perfect(q) : 0 }
  })
  return out.sort((a, b) => b.score - a.score)
}

/** Is the top song clearly ahead by sound? */
export function soundsConfident(c: (Candidate & { sure: number })[]): boolean {
  if (!c.length) return false
  const [a, b] = c
  return a.score >= 16 && a.sure >= 0.42 && (!b || a.score - b.score >= Math.max(6, a.score * 0.25))
}
