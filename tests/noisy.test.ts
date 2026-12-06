// How well Jai finds the song and the word being sung from badly heard words.
// Simulates speech recognition on crowd singing: dropped words, misheard letters, words run
// together or split, and stray words, then compares the word-by-word matcher with the
// sound-stream matcher (phonetic.ts), for finding the song and for following along.
import { identify, isConfident, identifySounds, soundsConfident } from '../src/lib/match'
import { findHit } from '../src/lib/align'
import { findHitSounds } from '../src/lib/align'
import { SONGS, type Song } from '../src/lib/library'

let seed = 7
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = <T,>(a: T[] | string) => a[Math.floor(rnd() * a.length)] as T
const SIMILAR: Record<string, string> = { b: 'pm', p: 'b', t: 'd', d: 'tr', g: 'k', k: 'g', j: 'cz', c: 'js', s: 'cz', n: 'm', m: 'n', l: 'r', r: 'ld', e: 'i', i: 'ey', o: 'u', u: 'o' }
const LETTERS = 'bcdeghijklmnoprstuy'

function mishear(key: string, level: number): string {
  let out = ''
  for (const ch of key) {
    const r = rnd()
    if (r < 0.06 * level) continue // dropped sound
    if (r < 0.2 * level) out += SIMILAR[ch] ? pick(SIMILAR[ch]) : ch
    else if (r < 0.24 * level) out += pick(LETTERS)
    else out += ch
  }
  return out
}

/** Heard keys for song words [a, b], with recognition errors at `level` (0 clean … 1.5 bad). */
function hear(song: Song, a: number, b: number, level: number): string[] {
  const out: string[] = []
  for (let i = a; i <= b; i++) {
    if (rnd() < 0.25 * level) continue // missed word
    let k = mishear(song.words[i].key, level)
    if (rnd() < 0.15 * level && i < b) k += mishear(song.words[++i].key, level) // run together
    if (k.length >= 4 && rnd() < 0.12 * level) {
      const cut = 2 + Math.floor(rnd() * (k.length - 3))
      out.push(k.slice(0, cut), k.slice(cut))
    } else if (k) out.push(k)
    if (rnd() < 0.1 * level) out.push(mishear(pick(['ki', 'he', 'to', 'na', 'ba', 'ye', 'so']), 1)) // stray word
  }
  return out
}

let fails = 0
for (const level of [0.5, 1, 1.5]) {
  const N = 300
  let wOk = 0, sOk = 0, wConf = 0, sConf = 0, wBad = 0, sBad = 0, wPos = 0, sPos = 0
  for (let t = 0; t < N; t++) {
    const song = pick(SONGS)
    const len = 4 + Math.floor(rnd() * 6)
    const a = Math.floor(rnd() * Math.max(1, song.words.length - len))
    const b = Math.min(song.words.length - 1, a + len - 1)
    const keys = hear(song, a, b, level)
    const w = identify(keys)
    const s = identifySounds(keys)
    if (w[0].song === song) { wOk++; if (Math.abs(w[0].position - b) <= 2) wPos++ }
    if (s[0].song === song) { sOk++; if (Math.abs(s[0].position - b) <= 2) sPos++ }
    if (isConfident(w)) w[0].song === song ? wConf++ : wBad++
    if (soundsConfident(s)) s[0].song === song ? sConf++ : sBad++
  }
  const pc = (x: number) => `${Math.round((100 * x) / N)}%`
  console.log(`errors ×${level}: right song  words ${pc(wOk)} / sounds ${pc(sOk)} · right word ±2  ${pc(wPos)} / ${pc(sPos)} · sure and right  ${pc(wConf)} / ${pc(sConf)} · sure and WRONG  ${wBad} / ${sBad}`)
  if (sBad > 2 || sOk < wOk - 6) fails++
}

// Following along: the highlight is a few words behind or ahead; the singers are at word b.
for (const level of [0.5, 1, 1.5]) {
  const N = 400
  let oldOk = 0, newOk = 0, oldWrong = 0, newWrong = 0
  for (let t = 0; t < N; t++) {
    const song = pick(SONGS)
    const b = 4 + Math.floor(rnd() * (song.words.length - 5))
    const a = Math.max(0, b - 3 - Math.floor(rnd() * 3))
    const cursor = Math.max(0, Math.min(song.words.length - 1, b + Math.round((rnd() - 0.6) * 14)))
    const keys = hear(song, a, b, level)
    // old: word by word
    let cur = cursor
    const recent: string[] = []
    let moved = false
    for (const k of keys) {
      recent.push(k)
      const h = findHit(song, cur, k, recent.slice(-4))
      if (h >= 0) { cur = h; moved = true }
    }
    if (moved) Math.abs(cur - b) <= 2 ? oldOk++ : oldWrong++
    const h = findHitSounds(song, cursor, keys)
    if (h >= 0) Math.abs(h - b) <= 2 ? newOk++ : newWrong++
  }
  const pc = (x: number) => `${Math.round((100 * x) / N)}%`
  console.log(`follow ×${level}: on the right word ±2  word-by-word ${pc(oldOk)} / sounds ${pc(newOk)} · moved to a wrong place ${pc(oldWrong)} / ${pc(newWrong)}`)
  if (newOk < oldOk) fails++
}
console.log(fails ? `${fails} checks failed` : 'noisy matching passed')
process.exit(fails ? 1 : 0)
