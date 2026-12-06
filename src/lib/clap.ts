// Adaptive clapping filter, on the phone.
//
// Claps are short, bright bursts of noise. Singing voices put most of their energy low
// and change smoothly. Every 8 ms the filter compares the bright (high-frequency) energy
// with its own running baseline, so it adapts to how loud this group claps and how loud
// the hall is, instead of using a fixed level. A clap is ducked for a few milliseconds
// (only the bright part; the low part of the voice is kept), with 24 ms of look-ahead so
// the duck starts before the clap's attack.
//
// It also learns the rhythm: once claps come at a steady interval it expects the next one
// and lowers its threshold around that moment, catching softer claps. The interval gives
// the clapping pace (claps per minute), which Jai uses as a speed hint for the highlight.
//
// The class is self-contained (no imports, no outside references) because its source is
// also loaded into an AudioWorklet for the live mic.

export interface ClapStats {
  /** Claps detected so far. */
  claps: number
  /** Claps per minute when the clapping is steady, else null. */
  perMin: number | null
  /** How steady the rhythm is, 0–1. */
  steadiness: number
  /** Average clap strength above the background, in dB. */
  strengthDb: number
  /** Share of time being ducked, 0–1. */
  ducked: number
}

export class ClapGate {
  sr: number
  hop = 128
  delay = 3 // hops of look-ahead
  buf: Float32Array
  w = 0
  prev = 0
  lp = 0
  lpA: number
  base = -12 // running log of bright energy
  baseInit = false
  oMean = 0
  oDev = 0.5
  gain = 1
  hold = 0
  inClap = false
  frame = 0
  onsets: number[] = []
  strengths: number[] = []
  total = 0
  duckedFrames = 0
  period = 0
  steady = 0
  floor = 0.08
  flags = 0

  constructor(sampleRate: number) {
    this.sr = sampleRate
    this.buf = new Float32Array(this.hop * (this.delay + 1))
    this.lpA = Math.exp((-2 * Math.PI * 1100) / sampleRate)
  }

  /** Processes exactly `hop` samples from `input` into `output`. */
  processBlock(input: Float32Array, output: Float32Array) {
    const H = this.hop
    let e = 0
    let hf = 0
    let p = this.prev
    for (let i = 0; i < H; i++) {
      const x = input[i] || 0
      e += x * x
      const d = x - p
      hf += d * d
      p = x
      this.buf[(this.w + i) % this.buf.length] = x
    }
    this.prev = p
    const ratio = hf / (e + 1e-9)
    const lhf = Math.log(hf / H + 1e-10)
    if (!this.baseInit) {
      this.base = lhf
      this.baseInit = true
    }
    const o = lhf - this.base
    let thr = Math.max(1.6, this.oMean + 4 * this.oDev)
    // Expecting a clap now (learned rhythm)? Be more sensitive.
    if (this.steady > 0.5 && this.onsets.length) {
      const since = this.frame - this.onsets[this.onsets.length - 1]
      const k = Math.round(since / this.period)
      if (k >= 1 && Math.abs(since - k * this.period) <= Math.max(2, this.period * 0.12)) thr *= 0.65
    }
    const bright = ratio > 0.45
    let clap = false
    if (!this.inClap && bright && o > thr) {
      clap = true
      this.inClap = true
      this.hold = 5
      this.onset(o)
    } else if (this.inClap) {
      this.hold--
      clap = this.hold > 0 || (bright && lhf > this.base + 0.7 && this.hold > -8)
      if (!clap) this.inClap = false
    }
    if (!clap) {
      // Learn the background only from frames without claps.
      this.base += 0.04 * (lhf - this.base)
      this.oMean += 0.02 * (o - this.oMean)
      this.oDev += 0.02 * (Math.abs(o - this.oMean) - this.oDev)
    }

    // Output the block from `delay` hops ago. It is ducked if it, the block before it or the
    // block after it was part of a clap (so the duck starts just before the attack).
    this.flags = (this.flags << 1) | (clap ? 1 : 0)
    const near = (this.flags >> (this.delay - 1)) & 0b111
    const g0 = this.gain
    const g1 = near ? this.floor : g0 + (1 - g0) * 0.5
    const len = this.buf.length
    const start = (this.w - this.delay * H + len * 4) % len
    for (let i = 0; i < H; i++) {
      const x = this.buf[(start + i) % len]
      this.lp = this.lpA * this.lp + (1 - this.lpA) * x
      const g = g0 + ((g1 - g0) * (i + 1)) / H
      output[i] = g * x + (1 - g) * 0.8 * this.lp
    }
    if (near) this.duckedFrames++
    this.gain = g1
    this.w = (this.w + H) % this.buf.length
    this.frame++
  }

  onset(o: number) {
    this.total++
    this.onsets.push(this.frame)
    this.strengths.push(o)
    if (this.onsets.length > 16) {
      this.onsets.shift()
      this.strengths.shift()
    }
    // Rhythm: median gap between recent claps (40–300 per minute).
    const gaps: number[] = []
    for (let i = 1; i < this.onsets.length; i++) {
      const g = this.onsets[i] - this.onsets[i - 1]
      const sec = (g * this.hop) / this.sr
      if (sec >= 0.2 && sec <= 1.5) gaps.push(g)
    }
    if (gaps.length >= 3) {
      const s = gaps.slice().sort((a, b) => a - b)
      const med = s[s.length >> 1]
      const dev = gaps.map((g) => Math.abs(g - med)).sort((a, b) => a - b)[gaps.length >> 1]
      this.period = med
      this.steady = Math.max(0, Math.min(1, 1 - dev / (med * 0.25)))
    }
  }

  stats(): ClapStats {
    const sec = (this.period * this.hop) / this.sr
    const s = this.strengths
    return {
      claps: this.total,
      perMin: this.steady > 0.5 && sec > 0 ? Math.round(60 / sec) : null,
      steadiness: Math.round(this.steady * 100) / 100,
      strengthDb: s.length ? Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 4.34) : 0,
      ducked: this.frame ? this.duckedFrames / this.frame : 0,
    }
  }
}

/** Runs the clapping filter over a whole recording. */
export function filterClaps(x: Float32Array, sampleRate: number): { out: Float32Array; stats: ClapStats } {
  const g = new ClapGate(sampleRate)
  const H = g.hop
  const n = Math.ceil(x.length / H) + g.delay
  const out = new Float32Array(n * H)
  const inp = new Float32Array(H)
  const o = new Float32Array(H)
  for (let b = 0; b < n; b++) {
    inp.fill(0)
    inp.set(x.subarray(b * H, Math.min(x.length, (b + 1) * H)))
    g.processBlock(inp, o)
    out.set(o, b * H)
  }
  // Drop the look-ahead delay so the output lines up with the input.
  return { out: out.slice(g.delay * H, g.delay * H + x.length), stats: g.stats() }
}

/** AudioWorklet source for the live mic: the same class, posting its stats twice a second. */
export function clapWorkletSource(): string {
  return `
const ClapGate = (${ClapGate.toString()});
class JaiClapGate extends AudioWorkletProcessor {
  constructor() { super(); this.g = new ClapGate(sampleRate); this.n = 0; this.out = new Float32Array(128) }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0]
    const out = outputs[0] && outputs[0][0]
    if (!inp || !out) return true
    this.g.processBlock(inp, out)
    if (++this.n % 60 === 0) this.port.postMessage(this.g.stats())
    return true
  }
}
registerProcessor('jai-clap-gate', JaiClapGate)
`
}
