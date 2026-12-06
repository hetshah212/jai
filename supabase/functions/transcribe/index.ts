// Supabase Edge Function version of server/transcribe-server.mjs.
// Deploy: supabase functions deploy transcribe --no-verify-jwt
//         supabase secrets set GROQ_API_KEY=...
// Then set VITE_ASR_URL=https://<project>.supabase.co/functions/v1/transcribe in the app.
const MODEL = Deno.env.get('WHISPER_MODEL') ?? 'whisper-large-v3-turbo'
const MAX = 1_200_000 // ≈ 37 s of 16 kHz WAV
const cors = { 'Access-Control-Allow-Origin': Deno.env.get('ALLOW_ORIGIN') ?? '*', 'Access-Control-Allow-Headers': 'content-type, authorization, apikey' }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors })
  if (Number(req.headers.get('content-length') ?? 0) > MAX) return new Response('clip too long', { status: 413, headers: cors })
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File) || file.size > MAX) return new Response('bad clip', { status: 400, headers: cors })
  const fd = new FormData()
  fd.append('file', file, 'clip.wav')
  fd.append('model', MODEL)
  fd.append('language', String(form.get('language') ?? 'hi').slice(0, 2))
  const prompt = String(form.get('prompt') ?? '').slice(0, 400)
  if (prompt) fd.append('prompt', prompt)
  fd.append('temperature', '0')
  fd.append('response_format', 'verbose_json')
  fd.append('timestamp_granularities[]', 'word')
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${Deno.env.get('GROQ_API_KEY')}` },
    body: fd,
  })
  if (!r.ok) return new Response('AI service error', { status: 502, headers: cors })
  const j = await r.json()
  const out = { text: j.text ?? '', words: (j.words ?? []).map((w: { word: string; start: number; end: number }) => ({ word: w.word, start: w.start, end: w.end })) }
  return new Response(JSON.stringify(out), { headers: { ...cors, 'content-type': 'application/json' } })
})
