// Sound-alike matching of heard words against lyrics, as one stream of sounds.
//
// Speech recognition on singing gets word boundaries wrong ("jagdish" → "jag dish"), drops
// short words and mishears letters. So instead of matching word by word, the phonetic keys
// of the last few heard words are joined into one string of sounds and lined up against the
// song's own string of sounds with local alignment (Smith–Waterman), where similar sounds
// (b/p, t/d, e/i, n/m …) count as near-matches. The end of the best alignment says which
// word is being sung. Works the same for Devanagari, Gujarati and English letters, because
// all three become the same phonetic keys first (script.ts).
import type { Song } from './library'

/** Sounds that are often confused when sung or misheard. */
const GROUPS = ['bp', 'td', 'gk', 'jcz', 'sz', 'nm', 'lr', 'ei', 'ou', 'eo', 'iy', 'bm', 'rd']
const NEAR = new Set<string>()
for (const g of GROUPS) for (const a of g) for (const b of g) if (a !== b) NEAR.add(a + b)

const MATCH = 2
const CLOSE = 0.6
const MISS = -1.1
const GAP = -1.2

function sim(a: string, b: string): number {
  if (a === b) return MATCH
  return NEAR.has(a + b) ? CLOSE : MISS
}

export interface SongSounds {
  text: string
  /** For each character of `text`, the word it comes from. */
  wordAt: Int32Array
}

const cache = new WeakMap<Song, SongSounds>()

/** The whole song as one string of sounds. */
export function songSounds(song: Song): SongSounds {
  let s = cache.get(song)
  if (s) return s
  let text = ''
  const at: number[] = []
  for (const w of song.words) {
    text += w.key
    for (let i = 0; i < w.key.length; i++) at.push(w.index)
  }
  s = { text, wordAt: Int32Array.from(at) }
  cache.set(song, s)
  return s
}

export interface Alignment {
  score: number
  /** Song word where the heard sounds end (the word being sung now). */
  end: number
  /** Song word where they start. */
  start: number
}

/** Best local alignment of the heard sounds `q` inside song characters [from, to).
 *  `bias(word)` can add a little to alignments ending at a given word (to prefer nearby). */
export function align(q: string, song: SongSounds, from = 0, to = song.text.length, bias?: (word: number) => number): Alignment {
  const n = q.length
  const s = song.text
  if (!n || to <= from) return { score: 0, end: -1, start: -1 }
  const m = to - from
  let prev = new Float32Array(m + 1)
  let cur = new Float32Array(m + 1)
  let prevStart = new Int32Array(m + 1)
  let curStart = new Int32Array(m + 1)
  let best = 0
  let bestEnd = -1
  let bestStart = -1
  for (let i = 1; i <= n; i++) {
    const qc = q[i - 1]
    cur[0] = 0
    curStart[0] = from
    for (let j = 1; j <= m; j++) {
      const diag = prev[j - 1] + sim(qc, s[from + j - 1])
      const up = prev[j] + GAP
      const left = cur[j - 1] + GAP
      let v = 0
      let st = from + j - 1
      if (diag > v) {
        v = diag
        st = prev[j - 1] > 0 ? prevStart[j - 1] : from + j - 1
      }
      if (up > v) {
        v = up
        st = prevStart[j]
      }
      if (left > v) {
        v = left
        st = curStart[j - 1]
      }
      cur[j] = v
      curStart[j] = st
      // Only alignments that use the end of the heard sounds tell us where the singers are now;
      // allow the last couple of heard sounds to be missing (often cut off).
      if (i >= n - 1) {
        const word = song.wordAt[from + j - 1]
        const total = v + (bias ? bias(word) : 0)
        if (total > best) {
          best = total
          bestEnd = from + j - 1
          bestStart = st
        }
      }
    }
    ;[prev, cur] = [cur, prev]
    ;[prevStart, curStart] = [curStart, prevStart]
  }
  if (bestEnd < 0) return { score: 0, end: -1, start: -1 }
  return { score: best, end: song.wordAt[bestEnd], start: song.wordAt[Math.max(from, bestStart)] }
}

/** Join heard phonetic keys (oldest first) into a string of sounds, at most `maxChars` long. */
export function heardSounds(keys: string[], maxChars = 36): string {
  let q = ''
  for (let i = keys.length - 1; i >= 0 && q.length < maxChars; i--) q = keys[i] + q
  return q.slice(-maxChars)
}

/** Score of a perfect match of `q` (to judge how good an alignment is). */
export function perfect(q: string): number {
  return q.length * MATCH
}
