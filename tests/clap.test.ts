// Synthetic test of the clapping filter: singing-like voices with claps at different
// paces and strengths, plus a no-clap control with soft "s" sounds.
import { filterClaps } from '../src/lib/clap'

const SR = 16000
let seed = 11
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())

function voice(sec: number, base = 57): Float32Array {
  const n = sec * SR
  const x = new Float32Array(n)
  let ph = 0
  const notes = [0, 2, 4, 5, 7, 5, 4, 2]
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const note = base + notes[Math.floor(t / 0.6) % notes.length]
    const f = 440 * 2 ** ((note - 69) / 12) * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t))
    ph += (2 * Math.PI * f) / SR
    let s = 0
    for (let k = 1; k <= 6; k++) s += Math.sin(k * ph) / k ** 1.3
    const breath = (t % 4.8) > 4.5 ? 0.1 : 1 // short breaths between phrases
    x[i] = 0.18 * s * breath
  }
  return x
}

function addSoftS(x: Float32Array, everySec: number) {
  // Fricatives: 120 ms of bright noise with a 25 ms fade-in.
  for (let t = 0.7; t < x.length / SR; t += everySec) {
    const a = Math.floor(t * SR)
    for (let i = 0; i < 0.12 * SR && a + i < x.length; i++) {
      const env = Math.min(1, i / (0.025 * SR)) * Math.min(1, (0.12 * SR - i) / (0.02 * SR))
      x[a + i] += 0.05 * env * gauss()
    }
  }
}

function addClaps(x: Float32Array, bpm: number, level: number): number[] {
  const at: number[] = []
  const gap = 60 / bpm
  let prevNoise = 0
  for (let t = 0.5; t < x.length / SR - 0.1; t += gap * (1 + 0.03 * gauss())) {
    const a = Math.floor(t * SR)
    const amp = level * (0.6 + 0.8 * rnd())
    at.push(a)
    for (let i = 0; i < 0.06 * SR && a + i < x.length; i++) {
      const n = gauss()
      const bright = n - 0.7 * prevNoise // tilt towards high frequencies like a real clap
      prevNoise = n
      x[a + i] += amp * bright * Math.exp(-i / (0.009 * SR))
    }
  }
  return at
}

function energy(x: Float32Array, a = 0, b = x.length) {
  let s = 0
  for (let i = a; i < b; i++) s += x[i] * x[i]
  return s
}

function sdr(ref: Float32Array, est: Float32Array) {
  let num = 0
  let den = 0
  for (let i = 0; i < ref.length; i++) {
    num += ref[i] * ref[i]
    den += (ref[i] - est[i]) ** 2
  }
  return 10 * Math.log10(num / den)
}

let fail = 0
for (const [bpm, level] of [[70, 0.5], [100, 0.9], [100, 0.25], [140, 0.6], [180, 0.4]] as const) {
  const clean = voice(20)
  const mix = clean.slice()
  const claps = addClaps(mix, bpm, level)
  const { out, stats } = filterClaps(mix, SR)
  // Clap energy removed: compare the residual (output − clean voice) to the claps alone.
  const clapsOnly = mix.map((v, i) => v - clean[i])
  const resid = out.map((v, i) => v - clean[i])
  const removedDb = 10 * Math.log10(energy(clapsOnly) / energy(resid))
  const before = sdr(clean, mix)
  const after = sdr(clean, out)
  const bpmErr = stats.perMin ? Math.abs(stats.perMin - bpm) / bpm : 1
  const ok = (after > before + 6 || after > 15) && stats.claps >= claps.length * 0.85 && stats.claps <= claps.length * 1.15 && bpmErr < 0.06
  if (!ok) fail++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${bpm}/min level ${level}: claps ${stats.claps}/${claps.length}, pace ${stats.perMin ?? '—'}/min, ` +
      `voice clarity ${before.toFixed(1)} → ${after.toFixed(1)} dB, clap energy −${removedDb.toFixed(1)} dB, ducked ${(stats.ducked * 100).toFixed(0)}%`,
  )
}

// The group speeds up: 90 a minute, then 120. The filter should follow the new pace.
{
  const a = voice(12)
  addClaps(a, 90, 0.5)
  const b = voice(12)
  addClaps(b, 120, 0.5)
  const x = new Float32Array(a.length + b.length)
  x.set(a)
  x.set(b, a.length)
  const { stats } = filterClaps(x, SR)
  const ok = stats.perMin !== null && Math.abs(stats.perMin - 120) <= 5
  if (!ok) fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} speeding up 90 → 120 a minute: now ${stats.perMin ?? '—'} a minute`)
}

// Control: no claps, singing with soft "s" sounds. Should duck almost nothing.
{
  const clean = voice(20)
  addSoftS(clean, 1.3)
  const { out, stats } = filterClaps(clean, SR)
  const keep = sdr(clean, out)
  const ok = stats.ducked < 0.03 && keep > 20
  if (!ok) fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} no claps: false claps ${stats.claps}, ducked ${(stats.ducked * 100).toFixed(1)}%, voice kept at ${keep.toFixed(1)} dB`)
}

// Speed of the filter.
{
  const x = voice(60)
  const t0 = performance.now()
  filterClaps(x, SR)
  console.log(`speed: 60 s of audio in ${(performance.now() - t0).toFixed(0)} ms`)
}

if (fail) {
  console.log(`${fail} clap cases failed`)
  process.exit(1)
}
console.log('clap filter passed')
