// Audio capture and AI noise cleanup, all on the phone.
//
// Chain: mic (or file) → high-pass 120 Hz (drops dholak thump and hum) → adaptive
// clapping filter (see clap.ts) → GTCRN neural
// speech enhancement (a tiny 200 KB model that keeps voices and removes harmonium drone,
// bells and chatter) → recorder. Everything runs at 16 kHz, the rate Whisper expects.
import { GtcrnWorkletNode, loadGtcrn } from '@sapphi-red/web-noise-suppressor'
import gtcrnWorkletUrl from '@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url'
import gtcrnWasmUrl from '@sapphi-red/web-noise-suppressor/gtcrn.wasm?url'
import { clapWorkletSource, filterClaps, type ClapStats } from './clap'

export type { ClapStats } from './clap'

export const SAMPLE_RATE = 16000

let wasm: Promise<ArrayBuffer> | null = null
const loadedCtx = new WeakSet<BaseAudioContext>()

// Collects what it hears at 16 kHz, whatever rate the phone's audio runs at (iPhones run at
// 48 kHz and give silence if asked for 16 kHz), and posts the loudness for the level meter.
const RECORDER_SRC = `
class JaiRecorder extends AudioWorkletProcessor {
  constructor(opts) {
    super()
    this.step = sampleRate / ((opts.processorOptions && opts.processorOptions.rate) || sampleRate)
    this.pos = 0
    this.prev = 0
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    if (this.step === 1) { this.port.postMessage(ch.slice(0)); return true }
    const out = []
    // Linear interpolation; pos runs over [-1, ch.length) with -1 meaning the last block's end.
    while (this.pos < ch.length - 1) {
      const i = Math.floor(this.pos), f = this.pos - i
      const a = i < 0 ? this.prev : ch[i]
      out.push(a + (ch[i + 1] - a) * f)
      this.pos += this.step
    }
    this.pos -= ch.length
    this.prev = ch[ch.length - 1]
    this.port.postMessage(Float32Array.from(out))
    return true
  }
}
registerProcessor('jai-recorder', JaiRecorder)
`
let recorderUrl: string | null = null
let clapUrl: string | null = null

async function prepare(ctx: BaseAudioContext, clean: boolean) {
  if (loadedCtx.has(ctx)) return
  recorderUrl ??= URL.createObjectURL(new Blob([RECORDER_SRC], { type: 'application/javascript' }))
  await ctx.audioWorklet.addModule(recorderUrl)
  clapUrl ??= URL.createObjectURL(new Blob([clapWorkletSource()], { type: 'application/javascript' }))
  await ctx.audioWorklet.addModule(clapUrl)
  if (clean) {
    wasm ??= loadGtcrn({ url: gtcrnWasmUrl })
    await wasm
    await ctx.audioWorklet.addModule(gtcrnWorkletUrl)
  }
  loadedCtx.add(ctx)
}

/** Builds the cleanup chain on `input` and returns its last node. */
async function cleanupChain(ctx: BaseAudioContext, input: AudioNode, clean: boolean): Promise<AudioNode> {
  return (await chain(ctx, input, clean, false)).out
}

interface Chain {
  /** After the low-cut and clapping filters (for pitch tracking). */
  filtered: AudioNode
  /** After everything, including the AI cleanup when on (for speech-to-text). */
  out: AudioNode
  /** Latest clapping figures, when the clapping filter is in the chain. */
  claps: () => ClapStats | null
}

async function chain(ctx: BaseAudioContext, input: AudioNode, clean: boolean, claps = true): Promise<Chain> {
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 120
  input.connect(hp)
  let filtered: AudioNode = hp
  let latest: ClapStats | null = null
  if (claps) {
    const gate = new AudioWorkletNode(ctx, 'jai-clap-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
    gate.port.onmessage = (e) => (latest = e.data as ClapStats)
    hp.connect(gate)
    filtered = gate
  }
  if (!clean) return { filtered, out: filtered, claps: () => latest }
  const nn = new GtcrnWorkletNode(ctx as AudioContext, { maxChannels: 1, wasmBinary: await wasm! })
  filtered.connect(nn)
  return { filtered, out: nn, claps: () => latest }
}

/** Records what reaches `from`, keeping only the last KEEP_SECONDS (so listening for a whole
 *  song never fills the phone's memory). `dropped()` counts samples let go from the start. */
const KEEP_SECONDS = 40

function collector(ctx: AudioContext, from: AudioNode, sink: AudioNode, keep = KEEP_SECONDS) {
  const rec = new AudioWorkletNode(ctx, 'jai-recorder', { processorOptions: { rate: SAMPLE_RATE } })
  const chunks: Float32Array[] = []
  let total = 0
  let dropped = 0
  let level = 0
  rec.port.onmessage = (e) => {
    const c = e.data as Float32Array
    if (!c.length) return
    chunks.push(c)
    total += c.length
    // Loudness for the level meter, smoothed so it doesn't flicker.
    let sq = 0
    for (let i = 0; i < c.length; i++) sq += c[i] * c[i]
    level = level * 0.9 + Math.sqrt(sq / c.length) * 0.1
    while (total - chunks[0].length >= keep * SAMPLE_RATE) {
      const old = chunks.shift()!
      total -= old.length
      dropped += old.length
    }
  }
  from.connect(rec)
  rec.connect(sink)
  return {
    samples: () => {
      const all = new Float32Array(total)
      let o = 0
      for (const c of chunks) {
        all.set(c, o)
        o += c.length
      }
      return all
    },
    dropped: () => dropped,
    level: () => level,
    node: rec,
  }
}

export interface LiveRecording {
  /** The last 40 seconds through the AI cleanup (16 kHz mono), for speech-to-text. */
  samples(): Float32Array
  /** Samples of `samples()` already let go from the start (to count positions in the whole listen). */
  dropped(): number
  /** The same audio with only the low-cut filter, for pitch (tune) tracking. */
  rawSamples(): Float32Array
  /** What the clapping filter has learned so far (null until it reports). */
  clapStats(): ClapStats | null
  /** Loudness right now (about 0 to 0.3), for the level meter. */
  level(): number
  /** performance.now() when recording started. */
  startedAt: number
  stop(): void
}

// One audio engine for the whole visit, at the phone's own rate. iPhones allow only a few, and
// only start one from a tap: call unlockAudio() first thing in the tap handler.
let shared: AudioContext | null = null

export function unlockAudio(): AudioContext | null {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    if (!shared || shared.state === 'closed') {
      shared = new AC()
      // iOS pauses audio on calls and app switches ("interrupted"); pick up again after.
      shared.onstatechange = () => {
        if (shared && shared.state !== 'running' && shared.state !== 'closed') shared.resume().catch(() => {})
      }
    }
    if (shared.state !== 'running') shared.resume().catch(() => {})
    // A silent blip, which is what iOS waits for before it lets sound through.
    const b = shared.createBuffer(1, 1, shared.sampleRate)
    const n = shared.createBufferSource()
    n.buffer = b
    n.connect(shared.destination)
    n.start(0)
    return shared
  } catch {
    return null
  }
}

/** Opens the mic: a plain mono stream, falling back to no options for browsers that refuse them. */
async function openMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('This browser has no microphone access. Open the site in Safari or Chrome, over https.'), { name: 'NoMic' })
  try {
    return await navigator.mediaDevices.getUserMedia({
      // No phone "voice call" processing: it squashes singing and music to near silence.
      // Jai brings the level up itself (see autoGain).
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
  } catch (e) {
    if ((e as Error).name === 'NotAllowedError') throw e
    return navigator.mediaDevices.getUserMedia({ audio: true })
  }
}

/** Automatic volume: phone microphones give singing across a room at a very low level, which
 *  the tune and fingerprint matching would treat as silence. This brings it up to a steady
 *  working level (up to 60 times louder), quickly turning down for loud moments so nothing
 *  distorts, and slowly turning up again. Pure silence is not boosted. */
const AGC_TARGET = 0.1
const AGC_MAX = 60
const AGC_NOISE = 0.0002

function autoGain(ctx: AudioContext, src: AudioNode) {
  const gain = ctx.createGain()
  const meter = ctx.createAnalyser()
  meter.fftSize = 2048
  src.connect(meter)
  src.connect(gain)
  const buf = new Float32Array(meter.fftSize)
  let g = 8 // a sensible start for a phone mic, so the first seconds aren't wasted
  gain.gain.value = g
  const id = window.setInterval(() => {
    meter.getFloatTimeDomainData(buf)
    let sq = 0
    for (let i = 0; i < buf.length; i++) sq += buf[i] * buf[i]
    const r = Math.sqrt(sq / buf.length)
    if (r < AGC_NOISE) return
    const want = Math.max(1, Math.min(AGC_MAX, AGC_TARGET / r))
    // Down fast (in about a tenth of a second), up slowly (over a couple of seconds).
    const down = want < g
    g = down ? want : g + (want - g) * 0.08
    gain.gain.setTargetAtTime(g, ctx.currentTime, down ? 0.03 : 0.3)
  }, 100)
  return {
    node: gain as AudioNode,
    stop() {
      window.clearInterval(id)
      try {
        src.disconnect(meter)
      } catch {
        /* already gone */
      }
    },
  }
}

/** Opens the mic and records through the cleanup chain until stop() is called. */
export async function recordMic(clean: boolean, keepSeconds = KEEP_SECONDS): Promise<LiveRecording> {
  const stream = await openMic()
  // The paid AI cleanup needs a 16 kHz engine of its own; everything else uses the shared one.
  const own = clean ? new AudioContext({ sampleRate: SAMPLE_RATE }) : null
  const ctx = own ?? unlockAudio() ?? new AudioContext()
  if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 800))])
  await prepare(ctx, clean)
  const src = ctx.createMediaStreamSource(stream)
  const agc = autoGain(ctx, src)
  const { filtered, out, claps } = await chain(ctx, agc.node, clean)
  // Keep the graph pulling without making sound.
  const mute = ctx.createGain()
  mute.gain.value = 0
  mute.connect(ctx.destination)
  // Above 7 kHz is dropped before going down to 16 kHz, so it doesn't fold back as noise.
  const antiAlias = (from: AudioNode) => {
    if (ctx.sampleRate === SAMPLE_RATE) return from
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 7000
    from.connect(lp)
    return lp
  }
  const cleanRec = collector(ctx, antiAlias(out), mute, keepSeconds)
  const rawRec = clean ? collector(ctx, antiAlias(filtered), mute, keepSeconds) : cleanRec
  return {
    startedAt: performance.now(),
    samples: cleanRec.samples,
    dropped: cleanRec.dropped,
    rawSamples: rawRec.samples,
    level: rawRec.level,
    clapStats: claps,
    stop() {
      stream.getTracks().forEach((t) => t.stop())
      agc.stop()
      try {
        src.disconnect()
        cleanRec.node.port.onmessage = null
        rawRec.node.port.onmessage = null
        mute.disconnect()
      } catch {
        /* already gone */
      }
      own?.close().catch(() => {})
    },
  }
}

/** Decodes an audio file to 16 kHz mono, filters clapping and optionally runs the AI cleanup.
 *  `raw` has the low-cut and clapping filters only (for tune tracking); `original` has neither. */
export async function processFile(
  file: Blob,
  clean: boolean,
  maxSeconds = 180,
  claps = true,
): Promise<{ raw: Float32Array; cleaned: Float32Array; original: Float32Array; clapStats: ClapStats | null }> {
  const bytes = await file.arrayBuffer()
  const tmp = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  const decoded = await tmp.decodeAudioData(bytes)
  const length = Math.min(decoded.length, Math.ceil(decoded.duration * SAMPLE_RATE), maxSeconds * SAMPLE_RATE)
  // The AI model loads inside the audio thread a moment after the graph starts. Offline
  // rendering runs faster than that, so pause at the very start, give the model time to
  // load, then play the file from a short offset and trim it off afterwards.
  const LEAD = 0.064
  const lead = Math.round(LEAD * SAMPLE_RATE)
  const render = async (buffer: AudioBuffer, withClean: boolean, withLowCut: boolean) => {
    const ctx = new OfflineAudioContext(1, length + lead, SAMPLE_RATE)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    await prepare(ctx, withClean)
    if (withLowCut) (await cleanupChain(ctx, src, withClean)).connect(ctx.destination)
    else src.connect(ctx.destination)
    src.start(LEAD)
    ctx.suspend(128 / SAMPLE_RATE).then(async () => {
      await new Promise((r) => setTimeout(r, withClean ? 700 : 0))
      ctx.resume()
    })
    const buf = await ctx.startRendering()
    return buf.getChannelData(0).slice(lead)
  }
  const original = await render(decoded, false, false)
  const lowCut = await render(decoded, false, true)
  let raw: Float32Array = lowCut
  let clapStats: ClapStats | null = null
  if (claps) {
    const f = filterClaps(lowCut, SAMPLE_RATE)
    raw = f.out
    clapStats = f.stats
  }
  let cleaned: Float32Array = raw
  if (clean) {
    const b = new AudioBuffer({ length: raw.length, numberOfChannels: 1, sampleRate: SAMPLE_RATE })
    b.copyToChannel(Float32Array.from(raw), 0)
    // Already low-cut; run it through the AI cleanup (its own low-cut again is harmless).
    cleaned = await render(b, true, true)
  }
  return { raw, cleaned: normalize(cleaned), original, clapStats }
}

function normalize(x: Float32Array): Float32Array {
  let peak = 0
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
  if (peak < 1e-4 || peak > 0.9) return x
  const g = 0.9 / peak
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] * g
  return out
}

/** 16-bit PCM WAV, small enough to upload quickly (32 KB per second). */
export function toWav(samples: Float32Array, rate = SAMPLE_RATE): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([buf], { type: 'audio/wav' })
}

/** Root-mean-square loudness, to skip silent clips (no AI cost for silence). */
export function rms(x: Float32Array): number {
  let s = 0
  for (let i = 0; i < x.length; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, x.length))
}
