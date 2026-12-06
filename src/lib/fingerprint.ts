// Shazam-style audio fingerprinting, entirely on the phone, no AI.
//
// How it works (the same idea Shazam published in 2003):
// 1. Turn the sound into a spectrogram (which frequencies are loud at each moment).
// 2. Keep only the strongest peaks: a "constellation" of points that survives noise,
//    chatter and a cheap phone microphone.
// 3. Pair each peak with a few peaks just after it. Each pair becomes a hash:
//    (frequency 1, frequency 2, time between them).
// 4. To identify, hash what the phone hears and look up the same hashes in each reference
//    recording. A true match has many hashes that agree on one time offset.
//
// This recognises a specific recording, for example a recorded aarti played on the temple
// speakers, within a few seconds, and tells exactly where in it we are. Live singing is
// never the same recording twice, so for that Jai uses tune matching (melody.ts) and words.

const RATE = 8000 // analyse at 8 kHz: voices and instruments up to 4 kHz
const N = 1024 // FFT size (128 ms)
const HOP = 256 // 32 ms between frames
export const FRAMES_PER_SECOND = RATE / HOP
const BANDS = [[6, 20], [20, 40], [40, 80], [80, 160], [160, 320], [320, 511]] // FFT bins (~47 Hz to 4 kHz)
const PEAK_MIN = 3 // a peak must rise at least this much (natural log of power, about 13 dB)
const FAN_OUT = 5 // pairs per anchor peak
const PEAKS_PER_SECOND = 24 // strongest peaks kept per second
const MIN_DT = 1
const MAX_DT = 63 // frames (~2 s)
const MAX_DF = 120 // bins

function downsample(x: Float32Array, from: number): Float32Array {
  const f = Math.round(from / RATE)
  if (f <= 1) return x
  const n = Math.floor(x.length / f)
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let k = 0; k < f; k++) s += x[i * f + k]
    y[i] = s / f
  }
  return y
}

const hann = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
const rev = (() => {
  const r = new Uint16Array(N)
  const bits = Math.log2(N)
  for (let i = 0; i < N; i++) {
    let v = 0
    for (let b = 0; b < bits; b++) v |= ((i >> b) & 1) << (bits - 1 - b)
    r[i] = v
  }
  return r
})()

const COS = Float32Array.from({ length: N / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / N))
const SIN = Float32Array.from({ length: N / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / N))

/** In-place radix-2 FFT; returns magnitudes of bins 0..N/2-1 in `mag`. */
function fftMag(frame: Float32Array, re: Float32Array, im: Float32Array, mag: Float32Array) {
  for (let i = 0; i < N; i++) {
    re[rev[i]] = frame[i] * hann[i]
    im[rev[i]] = 0
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1
    const stride = N / size
    for (let i = 0; i < N; i += size) {
      for (let j = 0; j < half; j++) {
        const wr = COS[j * stride]
        const wi = SIN[j * stride]
        const a = i + j
        const b = a + half
        const tr = wr * re[b] - wi * im[b]
        const ti = wr * im[b] + wi * re[b]
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
  for (let k = 0; k < N / 2; k++) mag[k] = Math.log(0.01 + re[k] * re[k] + im[k] * im[k]) // floor: ignore near-silent bins
}

interface Peak {
  t: number
  f: number
  v: number
}

/** The constellation: the strongest point in each frequency band, kept only if it stands out. */
function peaks(x: Float32Array): Peak[] {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1)
  const re = new Float32Array(N)
  const im = new Float32Array(N)
  const spec: Float32Array[] = []
  const frame = new Float32Array(N)
  for (let t = 0; t < frames; t++) {
    frame.set(x.subarray(t * HOP, t * HOP + N))
    const mag = new Float32Array(N / 2)
    fftMag(frame, re, im, mag)
    spec.push(mag)
  }
  // Anchor on onsets: how much each frequency just rose compared with the moment before.
  // Notes starting (a new syllable, a strike, a chord change) are sharp in time, survive
  // noise and echo, and steady sounds such as the harmonium drone never rise.
  const rise = (t: number, f: number) => {
    let past = -Infinity
    for (let k = 2; k <= 4; k++) if (spec[t - k]) past = Math.max(past, spec[t - k][f])
    return past === -Infinity ? 0 : spec[t][f] - past
  }
  const R: Float32Array[] = spec.map((_, t) => {
    const r = new Float32Array(N / 2)
    for (let f = 1; f < N / 2 - 1; f++) r[f] = rise(t, f)
    return r
  })
  const out: Peak[] = []
  for (let t = 0; t < frames; t++) {
    for (const [a, b] of BANDS) {
      let best = a
      for (let f = a + 1; f < b; f++) if (R[t][f] + spec[t][f] * 0.1 > R[t][best] + spec[t][best] * 0.1) best = f
      const v = R[t][best]
      if (v < PEAK_MIN || spec[t][best] < -2) continue
      let isMax = true
      for (let dt = -3; dt <= 3 && isMax; dt++) {
        const s2 = R[t + dt]
        if (!dt || !s2) continue
        for (let df = -2; df <= 2; df++) if (s2[best + df] > v) { isMax = false; break }
      }
      if (isMax) out.push({ t, f: best, v })
    }
  }
  // Keep only the strongest peaks in each second, so noise can't crowd out the music.
  const kept: Peak[] = []
  const per = FRAMES_PER_SECOND
  for (let s0 = 0; s0 < frames; s0 += per) {
    const win = out.filter((p) => p.t >= s0 && p.t < s0 + per).sort((a, b) => b.v - a.v).slice(0, PEAKS_PER_SECOND)
    kept.push(...win.sort((a, b) => a.t - b.t || a.f - b.f))
  }
  return kept
}
/** A recording's fingerprint: hashes and the frame each anchor sits at. */
export interface Fingerprint {
  hashes: number[]
  times: number[]
}

export function fingerprint(samples: Float32Array, sampleRate: number): Fingerprint {
  return hashPeaks(peaks(downsample(samples, sampleRate)))
}

/** For a heard clip: fingerprints taken at four small time shifts and merged, so the
 *  clip's frames don't need to line up exactly with the reference's frames. */
export function fingerprintQuery(samples: Float32Array, sampleRate: number): Fingerprint {
  const x = downsample(samples, sampleRate)
  const hashes: number[] = []
  const times: number[] = []
  const seen = new Set<number>()
  for (let shift = 0; shift < HOP; shift += HOP / 4) {
    const fp = hashPeaks(peaks(x.subarray(shift)))
    for (let i = 0; i < fp.hashes.length; i++) {
      const key = fp.hashes[i] * 4096 + fp.times[i]
      if (seen.has(key)) continue
      seen.add(key)
      hashes.push(fp.hashes[i])
      times.push(fp.times[i])
    }
  }
  return { hashes, times }
}

function hashPeaks(p: Peak[]): Fingerprint {
  const hashes: number[] = []
  const times: number[] = []
  for (let i = 0; i < p.length; i++) {
    let made = 0
    for (let j = i + 1; j < p.length && made < FAN_OUT; j++) {
      const dt = p[j].t - p[i].t
      if (dt < MIN_DT) continue
      if (dt > MAX_DT) break
      if (Math.abs(p[j].f - p[i].f) > MAX_DF) continue
      // 9 bits f1, 9 bits f2, 6 bits dt
      hashes.push((p[i].f << 15) | (p[j].f << 6) | dt)
      times.push(p[i].t)
      made++
    }
  }
  return { hashes, times }
}

export interface PrintRef {
  id: string
  songId: string
  /** Length of the reference recording in seconds. */
  seconds: number
  print: Fingerprint
}

export interface PrintMatch {
  songId: string
  ref: PrintRef
  /** Hashes agreeing on the best time offset. */
  score: number
  /** Where in the reference the end of the heard clip is, 0–1. */
  at: number
}

/** Looks up a heard clip in the reference fingerprints. Best first. */
export function matchPrint(query: Fingerprint, refs: PrintRef[]): PrintMatch[] {
  if (!query.hashes.length) return []
  const qMap = new Map<number, number[]>()
  query.hashes.forEach((h, i) => {
    const l = qMap.get(h)
    if (l) l.push(query.times[i])
    else qMap.set(h, [query.times[i]])
  })
  const qEnd = query.times.length ? Math.max(...query.times) : 0
  const out: PrintMatch[] = []
  for (const ref of refs) {
    const offsets = new Map<number, number>()
    const { hashes, times } = ref.print
    for (let i = 0; i < hashes.length; i++) {
      const qs = qMap.get(hashes[i])
      if (!qs) continue
      for (const qt of qs) {
        const off = times[i] - qt
        // Bin offsets by 2 frames to allow small timing wobble.
        const k = Math.round(off / 2)
        offsets.set(k, (offsets.get(k) ?? 0) + 1)
      }
    }
    let best = 0
    let bestK = 0
    for (const [k, n] of offsets) {
      const n2 = n + (offsets.get(k - 1) ?? 0) * 0.5 + (offsets.get(k + 1) ?? 0) * 0.5
      if (n2 > best) {
        best = n2
        bestK = k
      }
    }
    if (best > 0) {
      const endFrame = bestK * 2 + qEnd
      out.push({ songId: ref.songId, ref, score: Math.round(best), at: Math.min(1, Math.max(0, endFrame / FRAMES_PER_SECOND / ref.seconds)) })
    }
  }
  return out.sort((a, b) => b.score - a.score)
}

/** A sure match: many agreeing hashes, well ahead of any other song. */
export function printConfident(m: PrintMatch[]): boolean {
  const top = m[0]
  if (!top || top.score < 10) return false
  const other = m.find((x) => x.songId !== top.songId)
  return !other || top.score >= other.score * 2
}

/** Compact storage: hashes and times interleaved, base-36 is avoided to keep it fast. */
export function packPrint(p: Fingerprint): number[] {
  const out: number[] = []
  for (let i = 0; i < p.hashes.length; i++) out.push(p.hashes[i], p.times[i])
  return out
}

export function unpackPrint(a: number[]): Fingerprint {
  const hashes: number[] = []
  const times: number[] = []
  for (let i = 0; i + 1 < a.length; i += 2) {
    hashes.push(a[i])
    times.push(a[i + 1])
  }
  return { hashes, times }
}
