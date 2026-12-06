// Script conversion and phonetic keys.
// Devanagari (U+0900–097F) and Gujarati (U+0A80–0AFF) share the same Brahmic layout,
// so letters convert by a fixed offset.

export type Script = 'hi' | 'gu' | 'en'

const DEVA_START = 0x0900
const DEVA_END = 0x097f
const GUJ_OFFSET = 0x0180
// Shared punctuation that Gujarati text also uses as-is.
const KEEP = new Set([0x0964, 0x0965])

export function devanagariToGujarati(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFD')) {
    const cp = ch.codePointAt(0)!
    if (cp >= DEVA_START && cp <= DEVA_END && !KEEP.has(cp)) {
      out += String.fromCodePoint(cp + GUJ_OFFSET)
    } else out += ch
  }
  return out.normalize('NFC')
}

export function gujaratiToDevanagari(text: string): string {
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp >= 0x0a80 && cp <= 0x0aff) out += String.fromCodePoint(cp - GUJ_OFFSET)
    else out += ch
  }
  return out
}

// Rough Devanagari → Latin used only for matching (no inherent "a" is added,
// which is fine because the key drops every "a" anyway).
const CONS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh',
  ष: 'sh', स: 's', ह: 'h', ळ: 'l',
}
const VOWEL_SIGNS: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai',
  'ो': 'o', 'ौ': 'au', 'ं': 'n', 'ँ': 'n', 'ः': '', '्': '', '़': '', 'ॅ': 'e', 'ॉ': 'o',
}
const VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o',
  औ: 'au', ॐ: 'om', ऑ: 'o',
}

function devaToRough(word: string): string {
  let out = ''
  for (const ch of word.normalize('NFD')) {
    out += CONS[ch] ?? VOWEL_SIGNS[ch] ?? VOWELS[ch] ?? (/[a-z]/i.test(ch) ? ch : '')
  }
  return out
}

/** Collapse a Latin spelling to a sound skeleton that ignores vowel length,
 *  aspiration, v/b, sh/s and the short "a" that singers and spellers drop. */
export function romanKey(word: string): string {
  let s = word.toLowerCase().replace(/[^a-z]/g, '')
  s = s
    .replace(/chh/g, 'c').replace(/ch/g, 'c').replace(/sh/g, 's')
    .replace(/([kgcjtdpb])h/g, '$1')
    .replace(/f/g, 'p').replace(/[wv]/g, 'b').replace(/z/g, 'j').replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/(ou|au)/g, 'o')
    .replace(/(ai|ei)/g, 'e')
    .replace(/a/g, '')
    // "jai"/"जय", "main"/"मैं": a y that is not followed by a vowel sounds like e
    .replace(/y(?=[^eiou]|$)/g, 'e')
    .replace(/(.)\1+/g, '$1')
  // a trailing "h" (visarga, "Om namah") is rarely heard
  return s.replace(/h$/, '')
}

const DEVA_RE = /[ऀ-ॿ]/
const GUJ_RE = /[઀-૿]/

/** Phonetic key for a word in any of the three scripts. */
export function phoneticKey(word: string): string {
  let w = word
  if (GUJ_RE.test(w)) w = gujaratiToDevanagari(w)
  if (DEVA_RE.test(w)) w = devaToRough(w)
  return romanKey(w)
}

export function levenshtein(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      cur.push(v)
      if (v < best) best = v
    }
    if (best > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

/** Do two phonetic keys sound alike? Short keys must match exactly. */
export function keysMatch(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const len = Math.min(a.length, b.length)
  if (len < 3) return false
  return levenshtein(a, b, 1) <= 1
}

/** Strip punctuation for display-free comparisons, keep it for display. */
export function splitWords(line: string): string[] {
  return line.trim().split(/\s+/).filter((w) => /[\p{L}\p{M}\p{N}]/u.test(w))
}
