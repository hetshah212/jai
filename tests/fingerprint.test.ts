// Synthetic test of Shazam-style fingerprinting: recorded songs played over a noisy hall.
import { fingerprint, fingerprintQuery, matchPrint, printConfident, type PrintRef } from '../src/lib/fingerprint'

const SR = 16000
let seed = 3
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())

/** A "recording": a sung melody, a second instrument line, a drone and tabla strokes,
 *  all from a seed, so each song is different but repeatable. */
function recording(songSeed: number, sec: number, tempo = 1, timbre = 1): Float32Array {
  seed = songSeed
  const x = new Float32Array(Math.floor(sec * SR))
  const line = (base: number, amp: number, harm: number, lens: number[]) => {
    let t = 0
    let ph = 0
    while (t < sec) {
      const d = lens[Math.floor(rnd() * lens.length)] / tempo
      const f = base * 2 ** ([0, 2, 4, 5, 7, 9, 11, 12][Math.floor(rnd() * 8)] / 12)
      const a = Math.floor(t * SR)
      const n = Math.floor(d * SR)
      for (let i = 0; i < n && a + i < x.length; i++) {
        ph += (2 * Math.PI * f * (1 + 0.004 * Math.sin(i / 300))) / SR
        let s = 0
        for (let h = 1; h <= harm; h++) s += (Math.sin(h * ph) / h) * (h % 2 ? 1 : timbre)
        x[a + i] += amp * s * Math.min(1, i / 300, (n - i) / 500)
      }
      t += d
    }
  }
  line(220, 0.12, 8, [0.3, 0.45, 0.6, 0.9]) // voice
  line(440, 0.05, 4, [0.15, 0.3, 0.3, 0.45]) // harmonium / flute line
  for (let i = 0; i < x.length; i++) x[i] += 0.03 * Math.sin((2 * Math.PI * 110 * i) / SR) // drone
  // tabla: a stroke every quarter beat with one of a few pitches
  for (let t = 0; t < sec; t += 0.25 / tempo) {
    if (rnd() < 0.3) continue
    const f = [150, 210, 290, 420, 600][Math.floor(rnd() * 5)]
    const a = Math.floor(t * SR)
    for (let i = 0; i < 2400 && a + i < x.length; i++) x[a + i] += 0.12 * Math.sin((2 * Math.PI * f * i) / SR) * Math.exp(-i / 500)
  }
  return x
}

function hall(clip: Float32Array, snrDb: number): Float32Array {
  // Room: a simple echo, a phone's weak bass, and chatter-like noise at the given level.
  const y = new Float32Array(clip.length)
  let p = 0
  let e = 0
  for (let i = 0; i < clip.length; i++) e += clip[i] * clip[i]
  const noiseRms = Math.sqrt(e / clip.length) / 10 ** (snrDb / 20)
  let lp = 0
  for (let i = 0; i < clip.length; i++) {
    const echo = i > 2400 ? 0.4 * clip[i - 2400] : 0
    const v = clip[i] + echo
    const hp = v - p
    p = v * 0.97
    lp = 0.9 * lp + 0.1 * gauss()
    y[i] = hp + noiseRms * 3 * lp
  }
  return y
}

const songs = [11, 22, 33, 44, 55, 66, 77, 88, 99, 111]
const refs: PrintRef[] = songs.map((s, i) => {
  const r = recording(s, 90)
  return { id: `r${i}`, songId: `song${i}`, seconds: 90, print: fingerprint(r, SR) }
})
console.log(`reference fingerprints: ${refs.map((r) => r.print.hashes.length).join(', ')} hashes (90 s each)`)

let fail = 0
let elapsed = 0
let hits = 0
let confident = 0
let total = 0
const t0 = performance.now()
const need: Record<number, number> = { 10: 9, 5: 6, 0: 0 }
for (const snr of [10, 5, 0]) {
  hits = 0
  confident = 0
  total = 0
  for (let i = 0; i < songs.length; i++) {
    const full = recording(songs[i], 90)
    const start = 10 + ((i * 7) % 60)
    const clip = hall(full.slice(start * SR, (start + 8) * SR), snr)
    const m = matchPrint(fingerprintQuery(clip, SR), refs)
    total++
    if (m[0]?.songId === `song${i}`) hits++
    if (printConfident(m)) {
      if (m[0].songId === `song${i}`) confident++
      else {
        fail++
        console.log(`FAIL wrong confident match for song${i}`)
      }
    }
    const atErr = m[0] ? Math.abs(m[0].at * 90 - (start + 8)) : 99
    if (m[0]?.songId === `song${i}` && atErr > 1.5) {
      fail++
      console.log(`FAIL position off by ${atErr.toFixed(1)} s`)
    }
  }
  console.log(`speaker in a hall, noise ${snr} dB below the music: right song first ${hits}/${total}, sure ${confident}/${total}`)
  if (confident < need[snr]) fail++
}
void t0
const probe = recording(11, 10)
const t1 = performance.now()
for (let k = 0; k < 5; k++) matchPrint(fingerprintQuery(probe.slice(0, 8 * SR), SR), refs)
const perQuery = (performance.now() - t1) / 5

// Live singing of the same tune (different recording, tempo and voice) must not be "recognised".
let falseConf = 0
for (let i = 0; i < 5; i++) {
  const other = recording(songs[i], 30, 1.1, 0.2)
  const m = matchPrint(fingerprintQuery(hall(other.slice(5 * SR, 13 * SR), 6), SR), refs)
  if (printConfident(m)) falseConf++
}
// Unknown songs must not match either.
for (let i = 0; i < 5; i++) {
  const other = recording(500 + i, 20)
  const m = matchPrint(fingerprintQuery(hall(other.slice(5 * SR, 13 * SR), 6), SR), refs)
  if (printConfident(m)) falseConf++
}
console.log(`false confident matches: ${falseConf} of 10 (same tune sung differently, and unknown songs)`)
console.log(`about ${perQuery.toFixed(0)} ms per 8-second check`)

if (falseConf > 0) fail++
if (fail) {
  console.log('fingerprint test FAILED')
  process.exit(1)
}
console.log('fingerprint passed')
