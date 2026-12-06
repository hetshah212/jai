// Jai listening server: receives a short clip from the app and asks Whisper
// (large-v3-turbo on Groq) what was sung. Keeps the API key off the phone and caps cost.
//
//   GROQ_API_KEY=...  node server/transcribe-server.mjs        # real AI
//   JAI_MOCK=1        node server/transcribe-server.mjs        # no key: canned answers for testing
//
// Env: PORT (8787), ALLOW_ORIGIN (*), MAX_CLIP_BYTES (1200000 ≈ 37 s), RATE_PER_MIN (20 per IP).
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 8787)
const KEY = process.env.GROQ_API_KEY
const MOCK = !KEY && process.env.JAI_MOCK === '1'
const ORIGIN = process.env.ALLOW_ORIGIN ?? '*'
const MAX = Number(process.env.MAX_CLIP_BYTES ?? 1_200_000)
const RATE = Number(process.env.RATE_PER_MIN ?? 20)
const MODEL = process.env.WHISPER_MODEL ?? 'whisper-large-v3-turbo'

const hits = new Map()
function limited(ip) {
  const now = Date.now()
  const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000)
  list.push(now)
  hits.set(ip, list)
  return list.length > RATE
}

let billedSeconds = 0 // rough running total, printed to the log

async function handle(req, res) {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN)
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization')
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  if (req.method !== 'POST' || !req.url.startsWith('/api/transcribe')) return res.writeHead(404).end()
  if (limited(req.socket.remoteAddress)) return res.writeHead(429).end('slow down')

  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX) return res.writeHead(413).end('clip too long')
    chunks.push(c)
  }
  const body = Buffer.concat(chunks)
  const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body }).formData()
  const file = form.get('file')
  const language = String(form.get('language') ?? 'hi').slice(0, 2)
  const prompt = String(form.get('prompt') ?? '').slice(0, 400)
  if (!(file instanceof Blob)) return res.writeHead(400).end('no file')
  const seconds = Math.max(0, (file.size - 44) / 32000)
  billedSeconds += Math.max(10, seconds)

  let out
  if (MOCK) {
    // Spread the canned words evenly over the clip so timing code can be tested.
    const words = (process.env.JAI_MOCK_TEXT ?? 'ॐ जय जगदीश हरे स्वामी जय जगदीश हरे').split(/\s+/)
    const step = seconds / (words.length + 1)
    out = { text: words.join(' '), words: words.map((w, i) => ({ word: w, start: +(step * (i + 0.5)).toFixed(2), end: +(step * (i + 1.3)).toFixed(2) })) }
  } else if (KEY) {
    const fd = new FormData()
    fd.append('file', file, 'clip.wav')
    fd.append('model', MODEL)
    fd.append('language', language)
    if (prompt) fd.append('prompt', prompt)
    fd.append('temperature', '0')
    fd.append('response_format', 'verbose_json')
    fd.append('timestamp_granularities[]', 'word')
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: fd })
    if (!r.ok) {
      console.error('groq', r.status, await r.text())
      return res.writeHead(502).end('AI service error')
    }
    const j = await r.json()
    out = { text: j.text ?? '', words: (j.words ?? []).map((w) => ({ word: w.word, start: w.start, end: w.end })) }
  } else {
    return res.writeHead(503).end('Set GROQ_API_KEY (or JAI_MOCK=1 for testing).')
  }
  console.log(`${new Date().toISOString()} ${language} ${seconds.toFixed(1)}s → "${out.text.slice(0, 60)}"  (≈${(billedSeconds / 60).toFixed(1)} billed min so far)`)
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out))
}

createServer((req, res) => handle(req, res).catch((e) => { console.error(e); res.writeHead(500).end() })).listen(PORT, () =>
  console.log(`Jai listening server on :${PORT} (${KEY ? 'Groq ' + MODEL : MOCK ? 'MOCK answers' : 'no key set'})`),
)
