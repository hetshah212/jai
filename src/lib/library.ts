import { SONG_SOURCES, type SongSource } from '../data/songs'
import { devanagariToGujarati, phoneticKey, splitWords, type Script } from './script'

export interface Word {
  index: number // position in the whole song
  text: Record<Script, string>
  key: string // phonetic key
  lineEnd: boolean
  line: number // index of its line
}

export interface Line {
  index: number
  words: Word[]
  refrain: boolean
  stanza: number
}

export interface Song extends Omit<SongSource, 'lines'> {
  lines: Line[]
  words: Word[]
  firstLine: Record<Script, string>
  titleGu: string
  searchText: string
}

function build(src: SongSource): Song {
  const lines: Line[] = []
  const words: Word[] = []
  let stanza = 0
  for (const raw of src.lines) {
    if (raw === '--') {
      stanza++
      continue
    }
    const refrain = raw.startsWith('*')
    const [hiPart, enPart] = raw.replace(/^\*/, '').split('|')
    const hi = splitWords(hiPart)
    const en = splitWords(enPart)
    const line: Line = { index: lines.length, words: [], refrain, stanza }
    hi.forEach((h, i) => {
      const w: Word = {
        index: words.length,
        text: { hi: h, gu: devanagariToGujarati(h), en: en[i] ?? '' },
        key: phoneticKey(h),
        lineEnd: i === hi.length - 1,
        line: lines.length,
      }
      words.push(w)
      line.words.push(w)
    })
    lines.push(line)
  }
  const first = lines[0]
  const firstLine = {
    hi: first.words.map((w) => w.text.hi).join(' '),
    gu: first.words.map((w) => w.text.gu).join(' '),
    en: first.words.map((w) => w.text.en).join(' '),
  }
  const titleGu = devanagariToGujarati(src.title.hi)
  return {
    ...src,
    lines,
    words,
    firstLine,
    titleGu,
    searchText: [src.title.en, src.title.hi, titleGu, src.deity, src.kind, firstLine.en, firstLine.hi]
      .join(' ')
      .toLowerCase(),
  }
}

// Songs edited or added in the admin panel are kept in this browser and layered over the
// built-in list (see lib/songAdmin.ts).
export const CUSTOM_SONGS_KEY = 'jai.songs.custom'
export interface CustomSongs { songs: SongSource[]; deleted: string[] }

export function readCustomSongs(): CustomSongs {
  try {
    const v = JSON.parse(localStorage.getItem(CUSTOM_SONGS_KEY) ?? 'null') as CustomSongs | null
    if (v && Array.isArray(v.songs)) return { songs: v.songs, deleted: v.deleted ?? [] }
  } catch {
    /* ignore broken data */
  }
  return { songs: [], deleted: [] }
}

function sources(): SongSource[] {
  const custom = readCustomSongs()
  const byId = new Map(custom.songs.map((s) => [s.id, s]))
  const list = SONG_SOURCES.filter((s) => !custom.deleted.includes(s.id)).map((s) => byId.get(s.id) ?? s)
  for (const s of custom.songs) if (!SONG_SOURCES.some((b) => b.id === s.id) && !custom.deleted.includes(s.id)) list.push(s)
  return list
}

export const BUILT_IN_IDS = new Set(SONG_SOURCES.map((s) => s.id))
export const SONGS: Song[] = sources().map(build)
export const SONGS_BY_ID = new Map(SONGS.map((s) => [s.id, s]))

export function songTitle(song: Song, script: Script): string {
  if (script === 'hi') return song.title.hi
  if (script === 'gu') return song.titleGu
  return song.title.en
}
