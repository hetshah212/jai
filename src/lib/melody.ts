// Tune matching ("query by humming"), entirely on the phone.
//
// 1. Pitch tracking: the YIN algorithm finds the sung note 25 times a second.
// 2. Contour: notes become semitones, are smoothed, and silent or unclear moments are
//    dropped, giving the shape of the tune.
// 3. Matching: the heard contour is compared with every reference recording using
//    subsequence dynamic time warping, so it can match anywhere in the song, at 0.5–2×
//    the speed, in any key (both contours are shifted to line up) and even an octave
//    apart (women and men singing together).
// No AI service and no cost per use: a 10-second match against 30 references takes
// well under a second on a phone.

export const CONTOUR_FPS = 10

const RATE = 8000 // pitch is tracked at 8 kHz (enough for voices, 2× faster)
const WIN = 256
const HOP = RATE / 25 // 25 pitch estimates per second
const MIN_LAG = Math.floor(RATE / 900) // highest note ~900 Hz
const MAX_LAG = Math.ceil(RATE / 75) // lowest note ~75 Hz
const YIN_THRESHOLD = 0.2

function downsample(x: Float32Array, from: number): Float32Array {
  const f = from / RATE
  if (f === 1) return x
  const n = Math.floor(x.length / f)
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * f)
    let s = 0
    for (let k = 0; k < f; k++) s += x[a + k] ?? 0
    y[i] = s / f
  }
  return y
}

/** Pitch in MIDI semitones (NaN when unvoiced), 25 values per second. */
export function pitchTrack(samples: Float32Array, sampleRate: number): Float32Array {
  const x = downsample(samples, sampleRate)
  const frames = Math.max(0, Math.floor((x.length - WIN - MAX_LAG) / HOP))
  const out = new Float32Array(frames)
  const d = new Float32Array(MAX_LAG + 1)
  for (let f = 0; f < frames; f++) {
    const o = f * HOP
    // Skip near-silent frames.
    let energy = 0
    for (let j = 0; j < WIN; j++) energy += x[o + j] * x[o + j]
    if (energy / WIN < 1e-5) {
      out[f] = NaN
      continue
    }
    // Difference function and cumulative mean normalisation (YIN steps 2–3).
    let running = 0
    d[0] = 1
    for (let tau = 1; tau <= MAX_LAG; tau++) {
      let s = 0
      for (let j = 0; j < WIN; j++) {
        const v = x[o + j] - x[o + j + tau]
        s += v * v
      }
      running += s
      d[tau] = running > 0 ? (s * tau) / running : 1
    }
    // First dip under the threshold (YIN step 4), refined by parabolic interpolation.
    let tau = -1
    for (let t = MIN_LAG; t <= MAX_LAG; t++) {
      if (d[t] < YIN_THRESHOLD) {
        while (t + 1 <= MAX_LAG && d[t + 1] < d[t]) t++
        tau = t
        break
      }
    }
    if (tau < 0) {
      out[f] = NaN
      continue
    }
    let better = tau
    if (tau > 1 && tau < MAX_LAG) {
      const a = d[tau - 1]
      const b = d[tau]
      const c = d[tau + 1]
      const den = a - 2 * b + c
      if (den !== 0) better = tau + (a - c) / (2 * den)
    }
    const hz = RATE / better
    out[f] = 69 + 12 * Math.log2(hz / 440)
  }
  return out
}

/** The tune's shape: voiced semitones at CONTOUR_FPS, smoothed, unclear moments removed. */
export function contourOf(samples: Float32Array, sampleRate: number): Float32Array {
  return contourTimed(samples, sampleRate).contour
}

/** The contour plus, for each of its points, its time slot (seconds × CONTOUR_FPS) in the
 *  recording, so a match can say exactly when in the recording it is. */
export function contourTimed(samples: Float32Array, sampleRate: number): { contour: Float32Array; frames: Int32Array } {
  const p = pitchTrack(samples, sampleRate)
  const per = 25 / CONTOUR_FPS
  const bins: number[] = []
  for (let b = 0; b * per < p.length; b++) {
    const vals: number[] = []
    for (let i = Math.floor(b * per); i < Math.min(p.length, Math.floor((b + 1) * per)); i++) if (!Number.isNaN(p[i])) vals.push(p[i])
    bins.push(vals.length ? median(vals) : NaN)
  }
  // Median-smooth over 5 bins to remove octave jumps and glitches.
  const sm: number[] = []
  const frames: number[] = []
  for (let i = 0; i < bins.length; i++) {
    if (Number.isNaN(bins[i])) continue
    const w: number[] = []
    for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < bins.length && !Number.isNaN(bins[k])) w.push(bins[k])
    sm.push(median(w))
    frames.push(i)
  }
  return { contour: Float32Array.from(sm), frames: Int32Array.from(frames) }
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Distance between two notes in semitones, ignoring octaves, capped so one wrong note can't dominate. */
function noteCost(d: number): number {
  let x = ((d % 12) + 12) % 12
  if (x > 6) x = 12 - x
  return Math.min(x, 3)
}

/** Most likely key shifts between two contours, from their pitch-class histograms. */
function likelyShifts(q: Float32Array, r: Float32Array, n = 3): number[] {
  const hq = new Float64Array(12)
  const hr = new Float64Array(12)
  for (const v of q) hq[(((Math.round(v) % 12) + 12) % 12)]++
  for (const v of r) hr[(((Math.round(v) % 12) + 12) % 12)]++
  const scores: [number, number][] = []
  for (let s = 0; s < 12; s++) {
    let c = 0
    for (let k = 0; k < 12; k++) c += hq[k] * hr[(k + s) % 12]
    scores.push([s, c])
  }
  return scores.sort((a, b) => b[1] - a[1]).slice(0, n).map(([s]) => s)
}

/** Subsequence DTW: best average cost of matching all of `q` to any stretch of `r`,
 *  with steps that allow the query to be sung 0.5–2× as fast as the reference. */
function subseqDtw(q: Float32Array, r: Float32Array, shift: number): { cost: number; end: number } {
  const n = q.length
  const m = r.length
  const INF = 1e9
  let prev2 = new Float64Array(m).fill(INF)
  let prev = new Float64Array(m)
  // First query frame may start anywhere in the reference.
  for (let j = 0; j < m; j++) prev[j] = noteCost(q[0] + shift - r[j])
  for (let i = 1; i < n; i++) {
    const cur = new Float64Array(m).fill(INF)
    for (let j = 1; j < m; j++) {
      const c = noteCost(q[i] + shift - r[j])
      let best = prev[j - 1] // diagonal
      if (j >= 2 && prev[j - 2] + c < best) best = prev[j - 2] + c // reference faster (skip one)
      if (i >= 2 && prev2[j - 1] + c < best) best = prev2[j - 1] + c // query slower (repeat)
      cur[j] = best + c
    }
    prev2 = prev
    prev = cur
  }
  let cost = INF
  let end = 0
  for (let j = 0; j < m; j++) if (prev[j] < cost) {
    cost = prev[j]
    end = j
  }
  return { cost: cost / n, end }
}

export interface MelodyRef {
  id: string
  songId: string
  name: string
  contour: number[] // semitones at CONTOUR_FPS
  seconds: number
  added: string
  /** Shazam-style fingerprint of the same recording (fingerprint.ts, packed), if made. */
  print?: number[]
  /** Time slot (seconds × CONTOUR_FPS) of each contour point. */
  frames?: number[]
  /** When each lyric line starts in this recording (tapped along by an admin), in order sung. */
  marks?: LineMark[]
}

export interface LineMark {
  /** Seconds from the start of the recording. */
  t: number
  /** Song line index. */
  line: number
}

/** Seconds into the recording of contour point `i`. */
export function refTime(ref: MelodyRef, i: number): number {
  if (ref.frames?.length) return ref.frames[Math.max(0, Math.min(ref.frames.length - 1, i))] / CONTOUR_FPS
  return (i / Math.max(1, ref.contour.length)) * ref.seconds
}

/** Which song word is being sung `t` seconds into a recording with line marks?
 *  Within a line, words share the time by how long they are. */
export function wordAtTime(song: { lines: { words: { index: number; key: string }[] }[] }, marks: LineMark[], t: number): number {
  if (!marks.length) return -1
  let k = -1
  for (let i = 0; i < marks.length; i++) if (marks[i].t <= t) k = i
  if (k < 0) return song.lines[marks[0].line]?.words[0]?.index ?? -1
  const m = marks[k]
  const line = song.lines[m.line]
  if (!line) return -1
  const lineDur = k + 1 < marks.length ? marks[k + 1].t - m.t : medianLineDur(marks)
  const frac = Math.max(0, Math.min(0.999, (t - m.t) / Math.max(0.5, lineDur * 0.92)))
  const weights = line.words.map((w) => w.key.length + 1.5)
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let i = 0; i < line.words.length; i++) {
    acc += weights[i] / total
    if (frac < acc) return line.words[i].index
  }
  return line.words[line.words.length - 1].index
}

function medianLineDur(marks: LineMark[]): number {
  const d: number[] = []
  for (let i = 1; i < marks.length; i++) d.push(marks[i].t - marks[i - 1].t)
  return d.length ? median(d) : 6
}

export interface TunePlace {
  ref: MelodyRef
  /** Seconds into the reference recording where the singers are now. */
  t: number
  cost: number
}

/** Where in this song's (line-marked) references does the heard tune end? Searches near
 *  `expectT` (seconds into each reference) when given, so repeated tunes resolve to the
 *  right place. Returns null unless the match is clear. */
export function followTune(query: Float32Array, refs: MelodyRef[], expect?: (ref: MelodyRef) => number | null): TunePlace | null {
  if (query.length < 30) return null // ~3 s of clear singing
  const q = query.length > 100 ? query.slice(query.length - 100) : query
  let best: TunePlace | null = null
  for (const ref of refs) {
    if (!ref.marks?.length) continue
    const full = Float32Array.from(ref.contour)
    let lo = 0
    let hi = full.length
    const e = expect?.(ref)
    if (e != null) {
      // ±30 s around where we think they are (contour points are not evenly spaced in time).
      while (lo < full.length && refTime(ref, lo) < e - 30) lo++
      while (hi > lo && refTime(ref, hi - 1) > e + 30) hi--
    }
    const r = full.slice(lo, hi)
    if (r.length < q.length / 2) continue
    for (const shift of likelyShifts(q, r)) {
      const { cost, end } = subseqDtw(q, r, shift)
      if (!best || cost < best.cost) best = { ref, t: refTime(ref, lo + end), cost }
    }
  }
  return best && best.cost < 0.4 ? best : null
}

export interface MelodyMatch {
  songId: string
  cost: number // average semitone error per frame (lower is better)
  ref: MelodyRef
  /** Roughly how far into the song the match ends (0–1). */
  at: number
}

/** Rank songs by how well the heard tune fits their reference recordings. */
export function matchMelody(query: Float32Array, refs: MelodyRef[]): MelodyMatch[] {
  if (query.length < 25) return [] // need ~3 s of clear singing
  const q = query.length > 150 ? query.slice(query.length - 150) : query // last ~15 s
  const best = new Map<string, MelodyMatch>()
  for (const ref of refs) {
    const r = Float32Array.from(ref.contour)
    if (r.length < q.length / 2) continue
    // Octaves are already ignored by noteCost, so 12 shifts cover every key; try the likeliest few.
    for (const shift of likelyShifts(q, r)) {
      const { cost, end } = subseqDtw(q, r, shift)
      const cur = best.get(ref.songId)
      if (!cur || cost < cur.cost) best.set(ref.songId, { songId: ref.songId, cost, ref, at: end / r.length })
    }
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost)
}

/** Strict: open the song from the tune alone. */
export function melodyConfident(m: MelodyMatch[]): boolean {
  if (!m.length) return false
  const [a, b] = m
  return a.cost < 0.3 && (!b || b.cost >= a.cost * 1.6)
}

/** Looser: good enough to back up a word match, or to be the answer when time runs out. */
export function melodyLikely(m: MelodyMatch[]): boolean {
  if (!m.length) return false
  const [a, b] = m
  return a.cost < 0.45 && (!b || b.cost >= a.cost * 1.3)
}

/** Song word at `t` seconds into a reference: from its line marks, or roughly by how far
 *  through the recording it is when it has none. */
export function placeInSong(song: { words: unknown[]; lines: { words: { index: number; key: string }[] }[] }, ref: MelodyRef, t: number): number {
  if (ref.marks?.length) return wordAtTime(song, ref.marks, t)
  return Math.round(Math.max(0, Math.min(1, t / Math.max(1, ref.seconds))) * (song.words.length - 1))
}
