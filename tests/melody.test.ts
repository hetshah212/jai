// Synthetic check of tune matching: 10 made-up "songs", references sung in one key and speed,
// queries in a different key, 0.8–1.25× speed, an octave apart, with drone and noise.
import { contourOf, contourTimed, followTune, matchMelody, melodyConfident, melodyLikely, wordAtTime, type MelodyRef } from '../src/lib/melody'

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

// Following a known song by its tune: a reference with line marks every 7 notes; the crowd
// sings from somewhere in the middle, faster and in another key. Does Jai land on the right line?
let followOk = 0, followN = 0
const lineWords = Array.from({ length: 10 }, (_, l) => ({ words: Array.from({ length: 4 }, (_, w) => ({ index: l * 4 + w, key: 'jagdis'.slice(0, 2 + w) })) }))
for (let i = 0; i < 6; i++) {
  const tune = tunes[i]
  const { contour, frames } = contourTimed(sing(tune, 57, 1, 0.02), SR)
  const starts: number[] = []
  let t = 0
  tune.forEach((n, k) => { if (k % 7 === 0) starts.push(t); t += n.dur })
  const ref: MelodyRef = { id: 'f' + i, songId: 's', name: '', seconds: t, added: '', contour: Array.from(contour), frames: Array.from(frames),
    marks: starts.slice(0, 10).map((st, l) => ({ t: st, line: l })) }
  for (const [shift, speed, from] of [[2, 1.15, 14], [-4, 0.9, 30], [5, 1.0, 42]] as const) {
    const count = 14
    const q = contourOf(sing(tune, 57 + shift, speed, 0.08, from, count), SR)
    // Truth: the note being sung at the end of the clip is from + count - 1.
    const truthT = tune.slice(0, from + count).reduce((a, n) => a + n.dur, 0) - 0.2
    const place = followTune(q, [ref])
    followN++
    const truthWord = wordAtTime({ lines: lineWords }, ref.marks!, truthT)
    const gotWord = place ? wordAtTime({ lines: lineWords }, ref.marks!, place.t) : -1
    if (place && Math.abs(place.t - truthT) < 1.5) followOk++
    else console.log('follow miss', i, shift, speed, from, place && { t: place.t.toFixed(1), cost: place.cost.toFixed(2) }, 'truth', truthT.toFixed(1), gotWord, truthWord)
  }
}
console.log(`following by tune: within 1.5 s ${followOk}/${followN}`)
process.exit(ok / total >= 0.9 && falsePos === 0 && followOk / followN >= 0.8 ? 0 : 1)
