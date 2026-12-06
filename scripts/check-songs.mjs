import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../src/data/songs.ts', import.meta.url), 'utf8')
const lines = [...src.matchAll(/^\s+'(\*?)([^'|]+)\|([^']+)',?$/gm)]
let bad = 0
const words = (s) => s.trim().split(/\s+/).filter((w) => /[\p{L}\p{M}\p{N}]/u.test(w))
for (const m of lines) {
  const a = words(m[2]), b = words(m[3].replace(/\\'/g, "'"))
  if (a.length !== b.length) { bad++; console.log(`${a.length} vs ${b.length}: ${m[2]} | ${m[3]}`) }
}
console.log(`${lines.length} lyric lines checked, ${bad} mismatched`)
process.exit(bad ? 1 : 0)
