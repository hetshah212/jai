// Synthetic check of tune matching: 10 made-up "songs", references sung in one key and speed,
// queries in a different key, 0.8–1.25× speed, an octave apart, with drone and noise.
import { contourOf, matchMelody, melodyConfident, melodyLikely, type MelodyRef } from '../src/lib/melody'

const SR = 16000
let seed = 7
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)

// Bhajan-like tunes: notes from a major-ish scale, mostly stepwise.
const SCALE = [0, 2, 4, 5, 7, 9, 11, 12]
function makeTune(len: number): { note: number; dur: number }[] {
  const t = []
  let idx = 3
  for (let i = 0; i < len; i++) {
    idx = Math.max(0, Math.min(SCALE.length - 1, idx + Math.round((rand() - 0.5) * 3)))
    t.push({ note: SCALE[idx], dur: [0.3, 0.45, 0.6, 0.9][Math.floor(rand() * 4)] })
  }
  return t
}

function sing(tune: { note: number; dur: number }[], base: number, speed: number, noise: number, from = 0, count = tune.length): Float32Array {
  const parts: number[] = []
  let phase = 0
  let t = 0
  for (const n of tune.slice(from, from + count)) {
    const hz = 440 * 2 ** ((base + n.note - 69) / 12)
    const len = Math.round((n.dur / speed) * SR)
    for (let i = 0; i < len; i++) {
      const vib = 1 + 0.01 * Math.sin(2 * Math.PI * 5.5 * t)
      phase += (2 * Math.PI * hz * vib) / SR
      const env = Math.min(1, i / 400, (len - i) / 400)
      let v = 0
      for (let k = 1; k <= 6; k++) v += Math.sin(k * phase) / k
      // harmonium drone on the tonic + noise
      const drone = 0.25 * Math.sin((2 * Math.PI * 440 * 2 ** ((base - 12 - 69) / 12) * t))
      parts.push(0.4 * v * env + drone + noise * (rand() * 2 - 1))
      t += 1 / SR
    }
  }
  return Float32Array.from(parts)
}

const tunes = Array.from({ length: 10 }, () => makeTune(70))
const refs: MelodyRef[] = tunes.map((tune, i) => ({
  id: 'r' + i, songId: 'song' + i, name: 'ref', seconds: 0, added: '',
  contour: Array.from(contourOf(sing(tune, 57, 1, 0.02), SR)),
}))

let ok = 0, conf = 0, total = 0
const stats: string[] = []
const t0 = performance.now()
for (let i = 0; i < tunes.length; i++) {
  for (const [shift, speed, start] of [[3, 1.2, 10], [-5, 0.85, 30], [12, 1.0, 45], [7, 1.25, 20]] as const) {
    const q = contourOf(sing(tunes[i], 57 + shift, speed, 0.08, start, 16), SR)
    const m = matchMelody(q, refs)
    total++
    if (m[0]?.songId === 'song' + i) ok++
    if (m[0]?.songId === 'song' + i && melodyConfident(m)) conf++
    stats.push(`${m[0]?.songId === 'song' + i ? 'T' : 'F'} ${m[0]?.cost.toFixed(2)} ratio ${(m[1].cost / Math.max(0.01, m[0].cost)).toFixed(1)}`)
    if (m[0]?.songId !== 'song' + i) console.log('miss', i, shift, speed, m.slice(0, 2).map((x) => `${x.songId}:${x.cost.toFixed(2)}`))
  }
}
// A tune that is not in the library should not be confident.
let falsePos = 0
for (let k = 0; k < 5; k++) {
  const m = matchMelody(contourOf(sing(makeTune(20), 60, 1, 0.08), SR), refs)
  if (melodyConfident(m)) falsePos++
  console.log('unknown ratio', (m[1].cost / Math.max(0.01, m[0].cost)).toFixed(1), 'best', m[0]?.cost.toFixed(2), m[1]?.cost.toFixed(2), melodyLikely(m) ? '(likely!)' : '')
}
console.log(`top-1 ${ok}/${total}, confident ${conf}/${total}, false confident ${falsePos}/5, ${((performance.now() - t0) / (total + 5)).toFixed(0)} ms per query`)
process.exit(ok / total >= 0.9 && falsePos === 0 ? 0 : 1)
