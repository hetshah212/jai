// Call and response: a leader sings a line, then everyone repeats it.
//
// Jai looks for three clues in a short listen, all on the phone:
// 1. Words: the same line is heard twice in a row (the highlight would jump back).
// 2. Voices: one clear voice (the leader) alternating with many voices (the crowd).
//    A solo voice has one clean pitch; a crowd's voices are slightly apart in pitch and
//    timing, so the sound is less periodic, and it is usually louder.
// 3. Tune: the crowd's turn has the same tune as the leader's turn just before it.

const RATE = 8000
const WIN = 320 // 40 ms
const FPS = 10
const HOP = RATE / FPS
const MIN_LAG = Math.floor(RATE / 900)
const MAX_LAG = Math.ceil(RATE / 75)

export type Turn = 'leader' | 'crowd'

/** Leader and crowd turns closer than this (semitones on average) have the same tune. */
const TUNE_SAME = 0.45

export interface VoiceFrame {
  /** Loudness in dB (relative). */
  db: number
  /** How periodic the sound is: near 1 for one clear voice, lower for many voices or noise. */
  clarity: number
  /** Pitch in semitones (MIDI), NaN when unclear. */
  pitch: number
  /** Beating: how much the loudness flickers (dB). Many voices a little out of tune with
   *  each other beat against each other; one voice holds a steady loudness. */
  beat: number
}

/** Loudness flicker around each frame, from a 10 ms loudness track. */
function beating(x: Float32Array, frames: number): number[] {
  const B = RATE / 100
  const env: number[] = []
  for (let o = 0; o + B <= x.length; o += B) {
    let e = 0
    for (let j = 0; j < B; j++) e += x[o + j] * x[o + j]
    env.push(10 * Math.log10(e / B + 1e-10))
  }
  const top = Math.max(-100, ...env)
  const trend = env.map((_, i) => {
    let s = 0
    let n = 0
    for (let k = Math.max(0, i - 10); k <= Math.min(env.length - 1, i + 10); k++) {
      s += env[k]
      n++
    }
    return s / n
  })
  const out: number[] = []
  for (let f = 0; f < frames; f++) {
    const c = Math.round((f * HOP + WIN / 2) / B)
    const r: number[] = []
    for (let k = Math.max(0, c - 30); k <= Math.min(env.length - 1, c + 30); k++) {
      if (env[k] < top - 30) continue
      r.push(Math.min(6, Math.abs(env[k] - trend[k])))
    }
    r.sort((a, b) => a - b)
    out.push(r.length >= 20 ? r[r.length >> 1] * 1.48 : 0)
  }
  return out
}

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

/** Loudness, clarity and pitch ten times a second. */
export function voiceFrames(samples: Float32Array, sampleRate: number): VoiceFrame[] {
  const x = downsample(samples, sampleRate)
  const out: VoiceFrame[] = []
  const d = new Float32Array(MAX_LAG + 1)
  for (let o = 0; o + WIN + MAX_LAG < x.length; o += HOP) {
    let e = 0
    for (let j = 0; j < WIN; j++) e += x[o + j] * x[o + j]
    const db = 10 * Math.log10(e / WIN + 1e-10)
    if (e / WIN < 1e-6) {
      out.push({ db, clarity: 0, pitch: NaN, beat: 0 })
      continue
    }
    let run = 0
    d[0] = 1
    let best = 1
    let bestT = -1
    for (let t = 1; t <= MAX_LAG; t++) {
      let s = 0
      for (let j = 0; j < WIN; j++) {
        const v = x[o + j] - x[o + j + t]
        s += v * v
      }
      run += s
      d[t] = run > 0 ? (s * t) / run : 1
      if (t >= MIN_LAG && d[t] < best) {
        best = d[t]
        bestT = t
      }
    }
    // Prefer the first deep dip (the true period, not a multiple of it).
    for (let t = MIN_LAG; t <= MAX_LAG; t++) {
      if (d[t] < Math.max(0.2, best * 1.5)) {
        while (t + 1 <= MAX_LAG && d[t + 1] < d[t]) t++
        bestT = t
        break
      }
    }
    const clarity = Math.max(0, 1 - best)
    const pitch = best < 0.35 && bestT > 0 ? 69 + 12 * Math.log2(RATE / bestT / 440) : NaN
    out.push({ db, clarity, pitch, beat: 0 })
  }
  const b = beating(x, out.length)
  for (let i = 0; i < out.length; i++) out[i].beat = b[i]
  return out
}

function mean(v: number[]) {
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0
}

function medianSmooth(v: number[], r: number): number[] {
  return v.map((_, i) => {
    const w = v.slice(Math.max(0, i - r), i + r + 1).sort((a, b) => a - b)
    return w[w.length >> 1]
  })
}

export interface TurnSegment {
  turn: Turn
  /** Start and end in seconds from the start of the audio. */
  from: number
  to: number
}

export interface VoiceTurns {
  /** One label per frame (null for silence), after smoothing. */
  labels: (Turn | null)[]
  segments: TurnSegment[]
  /** How clearly the two kinds of sound differ (0 = not at all). */
  separation: number
}

/** Labels each moment as one clear voice (leader) or many voices (crowd). */
export function voiceTurns(frames: VoiceFrame[]): VoiceTurns {
  const loud = frames.filter((f) => f.db > -60)
  if (loud.length < FPS * 2) return { labels: frames.map(() => null), segments: [], separation: 0 }
  const maxDb = Math.max(...loud.map((f) => f.db))
  const active = frames.map((f) => f.db > maxDb - 30)
  // Score: beating, less clarity and more loudness point to the crowd.
  const score = frames.map((f) => 1.5 * Math.log(f.beat + 0.1) + (1 - f.clarity) * 4 + (f.db - maxDb) / 10)
  const vals = score.filter((_, i) => active[i])
  // Two groups (1-D k-means).
  let lo = Math.min(...vals)
  let hi = Math.max(...vals)
  for (let it = 0; it < 20; it++) {
    const mid = (lo + hi) / 2
    const a = vals.filter((v) => v < mid)
    const b = vals.filter((v) => v >= mid)
    if (!a.length || !b.length) break
    lo = mean(a)
    hi = mean(b)
  }
  const mid = (lo + hi) / 2
  const spread = Math.sqrt(mean(vals.map((v) => (v - (v < mid ? lo : hi)) ** 2))) + 1e-6
  const separation = (hi - lo) / spread
  const raw = score.map((s, i) => (active[i] ? (s >= mid ? 1 : 0) : -1))
  // Smooth over about a second, ignoring silent moments.
  const sm = medianSmooth(raw, 5)
  const labels: (Turn | null)[] = sm.map((v, i) => (!active[i] ? null : v >= 1 ? 'crowd' : v === 0 ? 'leader' : null))
  const segments: TurnSegment[] = []
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]
    if (!l) continue
    const last = segments[segments.length - 1]
    if (last && last.turn === l && i / FPS - last.to < 0.8) last.to = (i + 1) / FPS
    else segments.push({ turn: l, from: i / FPS, to: (i + 1) / FPS })
  }
  return { labels, segments: segments.filter((s) => s.to - s.from >= 0.8), separation }
}

/** Do two stretches of pitch have the same tune? Cost in semitones (lower = more alike).
 *  Either may start or end a little earlier than the other and be a little faster or slower,
 *  and voices an octave apart count as the same note. */
function tuneCost(a: number[], b: number[]): number {
  const pa = a.filter((v) => !Number.isNaN(v))
  const pb = b.filter((v) => !Number.isNaN(v))
  if (pa.length < 8 || pb.length < 8) return Infinity
  let best = Infinity
  for (const stretch of [0.8, 0.9, 1, 1.1, 1.25]) {
    const n = Math.max(8, Math.round(pb.length * stretch))
    const rb = Array.from({ length: n }, (_, i) => pb[Math.min(pb.length - 1, Math.floor(i / stretch))])
    const minOverlap = Math.max(8, Math.floor(Math.min(pa.length, rb.length) * 0.75))
    // Turns may start up to about a second apart within the phrase.
    for (let off = -Math.min(10, pa.length - minOverlap); off <= Math.min(10, rb.length - minOverlap); off++) {
      // a[i] lines up with rb[i + off]
      const xs: number[] = []
      for (let i = 0; i < pa.length; i++) {
        const j = i + off
        if (j >= 0 && j < rb.length) xs.push(pa[i] - rb[j])
      }
      if (xs.length < minOverlap) continue
      // Key-free: remove the typical difference, then fold octaves.
      const sorted = [...xs].sort((x, y) => x - y)
      const shift = sorted[sorted.length >> 1]
      let cost = 0
      for (const d0 of xs) {
        let d = (((d0 - shift) % 12) + 12) % 12
        if (d > 6) d = 12 - d
        cost += Math.min(d, 3)
      }
      best = Math.min(best, cost / xs.length)
    }
  }
  return best
}

export interface WordPass {
  /** Line index of each heard word, in the order heard. */
  line: number
  /** Word position. */
  pos: number
}

/** Times the same line was heard again straight after it was sung. */
export function repeatedLines(hits: WordPass[]): number {
  let n = 0
  for (let i = 1; i < hits.length; i++) {
    const a = hits[i - 1]
    const b = hits[i]
    if (b.line === a.line && b.pos <= a.pos - 2) n++
  }
  return n
}

export interface CallResponseResult {
  /** Very likely call and response. */
  likely: boolean
  /** Whose turn it was at the end of the listen, when clear. */
  turnNow: Turn | null
  /** Evidence, for the Test lab. */
  clues: string[]
  score: number
  turns: VoiceTurns
  /** How far each leader turn's tune was from the crowd turn after it (semitones; under 0.45 = same tune). */
  tuneCosts: number[]
}

/** Looks for call and response in a short listen (audio at any rate, plus the heard words). */
export function detectCallResponse(samples: Float32Array, sampleRate: number, hits: WordPass[] = []): CallResponseResult {
  const frames = voiceFrames(samples, sampleRate)
  const turns = voiceTurns(frames)
  const clues: string[] = []
  let score = 0

  const reps = repeatedLines(hits)
  if (reps > 0) {
    score += 2 * Math.min(reps, 2)
    clues.push(`the same line was heard twice in a row${reps > 1 ? ` (${reps} times)` : ''}`)
  }

  const segs = turns.segments
  let pairs = 0
  let tunePairs = 0
  const tuneCosts: number[] = []
  if (turns.separation > 2.2) {
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1]
      const b = segs[i]
      if (a.turn !== 'leader' || b.turn !== 'crowd') continue
      const la = a.to - a.from
      const lb = b.to - b.from
      if (la < 1 || lb < 1 || la > 15 || lb > 15 || lb / la > 2.5 || la / lb > 2.5) continue
      pairs++
      const pa = frames.slice(Math.round(a.from * FPS), Math.round(a.to * FPS)).map((f) => f.pitch)
      const pb = frames.slice(Math.round(b.from * FPS), Math.round(b.to * FPS)).map((f) => f.pitch)
      const c = tuneCost(pa, pb)
      tuneCosts.push(Math.round(c * 100) / 100)
      if (c < TUNE_SAME) tunePairs++
    }
  }
  if (pairs) {
    score += pairs * 0.5
    clues.push(`one voice then many voices took turns (${pairs}×)`)
  }
  if (tunePairs) {
    score += tunePairs * 1.5
    clues.push(`the crowd repeated the leader's tune (${tunePairs}×)`)
  }

  // Whose turn at the end: the last labelled second.
  let turnNow: Turn | null = null
  if ((reps > 0 || tunePairs > 0) && turns.separation > 2.2) {
    const tail = turns.labels.slice(-FPS).filter(Boolean) as Turn[]
    if (tail.length >= FPS / 2) {
      const crowd = tail.filter((t) => t === 'crowd').length
      turnNow = crowd > tail.length * 0.6 ? 'crowd' : crowd < tail.length * 0.4 ? 'leader' : null
    }
  }
  return { likely: reps > 0 || tunePairs > 0, turnNow, clues, score, turns, tuneCosts }
}
