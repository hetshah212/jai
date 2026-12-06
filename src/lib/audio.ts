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

const RECORDER_SRC = `
class JaiRecorder extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (ch) this.port.postMessage(ch.slice(0))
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

function collector(ctx: AudioContext, from: AudioNode, sink: AudioNode) {
  const rec = new AudioWorkletNode(ctx, 'jai-recorder')
  const chunks: Float32Array[] = []
  let total = 0
  let dropped = 0
  rec.port.onmessage = (e) => {
    const c = e.data as Float32Array
    chunks.push(c)
    total += c.length
    while (total - chunks[0].length >= KEEP_SECONDS * SAMPLE_RATE) {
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
  /** performance.now() when recording started. */
  startedAt: number
  stop(): void
}

/** Opens the mic and records through the cleanup chain until stop() is called. */
export async function recordMic(clean: boolean): Promise<LiveRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: !clean, autoGainControl: true },
  })
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
  await prepare(ctx, clean)
  const src = ctx.createMediaStreamSource(stream)
  const { filtered, out, claps } = await chain(ctx, src, clean)
  // Keep the graph pulling without making sound.
  const mute = ctx.createGain()
  mute.gain.value = 0
  mute.connect(ctx.destination)
  const cleanRec = collector(ctx, out, mute)
  const rawRec = clean ? collector(ctx, filtered, mute) : cleanRec
  return {
    startedAt: performance.now(),
    samples: cleanRec.samples,
    dropped: cleanRec.dropped,
    rawSamples: rawRec.samples,
    clapStats: claps,
    stop() {
      stream.getTracks().forEach((t) => t.stop())
      ctx.close().catch(() => {})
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
