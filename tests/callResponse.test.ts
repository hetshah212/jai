// Synthetic test of call-and-response detection: a solo leader and a crowd of voices.
import { detectCallResponse, repeatedLines } from '../src/lib/callResponse'

const SR = 16000
let seed = 5
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())

const PHRASES = [
  [0, 2, 4, 4, 2, 0, -1, 0],
  [4, 5, 7, 7, 5, 4, 2, 0],
  [7, 5, 4, 2, 4, 2, 0, 0],
]

/** One voice singing a phrase; detune in cents, onset jitter in seconds. */
function sing(out: Float32Array, at: number, sec: number, phrase: number[], base: number, detune: number, jitter: number, amp: number) {
  const n = Math.floor(sec * SR)
  let ph = rnd() * 6.28
  const vib = 4.5 + rnd() * 2
  const step = sec / phrase.length
  for (let i = 0; i < n; i++) {
    const t = i / SR - jitter
    const k = Math.max(0, Math.min(phrase.length - 1, Math.floor(t / step)))
    const note = base + phrase[k] + detune / 100
    const f = 440 * 2 ** ((note - 69) / 12) * (1 + 0.007 * Math.sin(2 * Math.PI * vib * (i / SR)))
    ph += (2 * Math.PI * f) / SR
    let s = 0
    for (let h = 1; h <= 6; h++) s += Math.sin(h * ph) / h ** 1.2
    const env = Math.min(1, i / (0.05 * SR), (n - i) / (0.1 * SR))
    const j = Math.floor(at * SR) + i
    if (j < out.length) out[j] += amp * s * env
  }
}

function crowd(out: Float32Array, at: number, sec: number, phrase: number[], voices = 7) {
  for (let v = 0; v < voices; v++) {
    const base = v % 3 === 0 ? 57 + 12 : 57 // some sing an octave up
    sing(out, at, sec, phrase, base, gauss() * 25, Math.abs(gauss()) * 0.08, 0.06)
  }
}

function noise(out: Float32Array, level: number) {
  for (let i = 0; i < out.length; i++) out[i] += level * gauss()
}

let fail = 0
function check(name: string, x: Float32Array, expectLikely: boolean, expectTurn: string | null = null) {
  const r = detectCallResponse(x, SR)
  const ok = r.likely === expectLikely && (expectTurn === null || r.turnNow === expectTurn)
  if (!ok) fail++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}: likely=${r.likely} score=${r.score} turnNow=${r.turnNow} separation=${r.turns.separation.toFixed(1)} ` +
      `segments=${r.turns.segments.map((s) => `${s.turn[0]}${s.from.toFixed(1)}-${s.to.toFixed(1)}`).join(' ')} | tune ${r.tuneCosts.join(',')} | ${r.clues.join('; ')}`,
  )
}

// 1. Leader then crowd, three lines, ending in a leader turn.
{
  const x = new Float32Array(SR * 26)
  let t = 0.3
  for (const p of PHRASES) {
    sing(x, t, 3.6, p, 57, 0, 0, 0.12)
    t += 4
    crowd(x, t, 3.6, p)
    t += 4
  }
  sing(x, t, 1.8, PHRASES[0], 57, 0, 0, 0.12)
  noise(x, 0.01)
  check('leader then crowd, 3 lines', x, true, 'leader')
}

// 2. A short 9-second re-sync: leader, then the crowd, ending in the crowd's turn.
{
  const x = new Float32Array(SR * 9)
  sing(x, 0.2, 3.8, PHRASES[1], 57, 0, 0, 0.12)
  crowd(x, 4.3, 4.5, PHRASES[1])
  noise(x, 0.01)
  check('9-second listen, leader then crowd', x, true, 'crowd')
}

// 2b. The leader is on a loud microphone (as loud as the crowd), with more background noise.
{
  const x = new Float32Array(SR * 18)
  let t = 0.3
  for (const p of PHRASES.slice(0, 2)) {
    sing(x, t, 3.6, p, 57, 0, 0, 0.3)
    t += 4
    crowd(x, t, 3.6, p)
    t += 4
  }
  noise(x, 0.03)
  check('loud leader microphone, noisy hall', x, true)
}

// 2c. A soloist sings a verse, then everyone sings a different tune (not a repeat).
{
  const x = new Float32Array(SR * 9)
  sing(x, 0.2, 3.8, PHRASES[0], 57, 0, 0, 0.12)
  crowd(x, 4.3, 4.5, PHRASES[2])
  noise(x, 0.01)
  check('soloist then a different tune', x, false)
}

// 3. Everyone sings together the whole time (no call and response).
{
  const x = new Float32Array(SR * 24)
  let t = 0.3
  for (let k = 0; k < 6; k++) {
    crowd(x, t, 3.8, PHRASES[k % 3])
    t += 4
  }
  noise(x, 0.01)
  check('crowd only', x, false)
}

// 4. One singer only (e.g. a recording of the leader alone).
{
  const x = new Float32Array(SR * 24)
  let t = 0.3
  for (let k = 0; k < 6; k++) {
    sing(x, t, 3.8, PHRASES[k % 3], 57, 0, 0, 0.12)
    t += 4
  }
  noise(x, 0.01)
  check('solo only', x, false)
}

// 5. Words: the same line heard twice in a row.
{
  const hits = [
    { line: 3, pos: 20 }, { line: 3, pos: 21 }, { line: 3, pos: 23 },
    { line: 3, pos: 20 }, { line: 3, pos: 22 }, { line: 4, pos: 25 },
  ]
  const n = repeatedLines(hits)
  const ok = n === 1
  if (!ok) fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} words heard twice: ${n} repeat`)
}

if (fail) {
  console.log(`${fail} call-and-response cases failed`)
  process.exit(1)
}
console.log('call and response passed')
