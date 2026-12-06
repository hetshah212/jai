# Jai · bhajan sing-along

Jai listens to people singing bhajans and aartis, recognises the song from its words, and shows the lyrics karaoke-style with the current word highlighted. Lyrics show in Hindi (Devanagari), Gujarati and English letters.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
npm test           # lyric checks + song-identification tests
```

Listening uses the browser's built-in speech recognition: Chrome, Edge and Safari support it, Firefox does not. It needs HTTPS (or localhost) and microphone permission. Without it, the type-in box, the song list and Pace/Tap modes still work.

## AI listening (for crowd singing)

Crowd singing is hard for ordinary speech recognition, so Jai has an AI listening engine:

1. **Noise cleanup on the phone (free):** a 120 Hz high-pass filter plus GTCRN, a tiny (200 KB) neural speech-enhancement model running in an AudioWorklet, removes harmonium drone, dholak, bells and chatter before anything is sent.
2. **Whisper large-v3-turbo (cloud, very cheap):** the phone sends short 16 kHz clips (a few seconds each, never continuous audio) to Jai's own server, which calls Groq. Silent clips are not sent.
3. **Lyrics-aware:** each request carries a prompt with the expected lyrics (song first lines when identifying; the nearby lines when re-syncing), so Whisper spells sung words the way the lyrics do. Results are then matched phonetically against the known lyrics.
4. **Word timestamps:** Whisper returns when each word was sung, so re-sync measures the crowd's speed precisely and corrects for network delay.

Run it locally:

```bash
GROQ_API_KEY=... node server/transcribe-server.mjs     # listening server on :8787
echo "VITE_ASR_URL=/api/transcribe" > .env.local
npm run dev                                            # /api is proxied to :8787
```

`JAI_MOCK=1 node server/transcribe-server.mjs` answers with canned text, for testing without a key. For hosting, `supabase/functions/transcribe` is the same server as a Supabase Edge Function.

Without `VITE_ASR_URL`, Jai uses the browser's built-in speech recognition (free, weaker on singing).

**Test lab (`#/lab`):** upload or record a temple recording; Jai plays it back before and after cleanup, transcribes it in 10-second pieces, names the song, shows the lines it heard and measures the crowd's speed.

## Sign-in

- **Demo mode (default):** with no Supabase keys, accounts are stored on the device.
- **Real accounts:** create a Supabase project, run `supabase/schema.sql`, enable Email and (optionally) Google sign-in, add your site URL to the auth redirect list, then copy `.env.example` to `.env` and fill in the URL and anon key.

## How it works

| Piece | File |
| --- | --- |
| Lyrics (10 traditional texts, Devanagari + romanised, word-aligned) | `src/data/songs.ts` |
| Gujarati conversion and phonetic keys | `src/lib/script.ts` |
| Song identification from heard words | `src/lib/match.ts` |
| Moving the highlight (automatic pace, re-sync, tap) | `src/lib/follow.ts` |
| Microphone + speech recognition | `src/lib/speech.ts`, `src/lib/hub.tsx` |
| Accounts, favourites, history, settings | `src/lib/account.tsx` |

**Identification:** heard words and lyric words are reduced to phonetic keys (vowel length, aspiration, v/b and sh/s merged), then each song is scored on matching words weighted by rarity plus a bonus for words heard in lyric order.

**Short mic use:** the microphone is never left on. *Listen* opens it for up to 12 seconds and switches it off the moment the song is recognised ("Success"). *Re-sync* on a song opens it for up to 8 seconds.

**Keeping pace:** each song has a usual tempo (`tempo` in `songs.ts`, words per second; a line's last word is held 1.8 beats). The highlight starts at that pace. People can press Slower/Faster (10% steps) or tap a line to jump. *Re-sync* matches the heard words to the lyrics, jumps the highlight to the line being sung, and measures the crowd's speed from the first and last matched words; that speed is remembered for the song on that device or account.

In the browser console, `jaiHear("jai jagdish hare")` feeds words as if they were sung.

## Adding songs

Add an entry to `src/data/songs.ts`. Each line is `"Devanagari | romanised"` with the same number of words on both sides; `--` starts a stanza and a leading `*` marks the refrain. `npm test` checks word counts.

Only add texts that are public domain or that you have permission to use. Do not copy transliterations or translations from lyric websites.

## Phone apps

The app is a static React build with relative paths, so it can be wrapped with Capacitor (`npx cap init`, `npx cap add ios|android`) for the app stores; use a native speech-recognition plugin there for better accuracy.
