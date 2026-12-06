// Tune references (pitch contours of real recordings), kept in the browser's IndexedDB.
// Only the tune's shape is stored, never the audio, so references are small (a few KB each).
// Admins can export them to a file and import them on another device, or bundle them into
// the app as built-in references (src/data/melodies.json).
import { useEffect, useState } from 'react'
import type { MelodyRef } from './melody'
import builtIn from '../data/melodies.json'

const DB = 'jai'
const STORE = 'melodyRefs'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const r = fn(db.transaction(STORE, mode).objectStore(STORE))
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

let cache: MelodyRef[] | null = null
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())

export async function listRefs(): Promise<MelodyRef[]> {
  if (cache) return cache
  let local: MelodyRef[] = []
  try {
    local = await tx<MelodyRef[]>('readonly', (s) => s.getAll() as IDBRequest<MelodyRef[]>)
  } catch {
    local = []
  }
  cache = [...(builtIn as MelodyRef[]), ...local]
  return cache
}

export async function addRef(ref: MelodyRef) {
  await tx('readwrite', (s) => s.put(ref))
  cache = null
  changed()
}

export async function deleteRef(id: string) {
  await tx('readwrite', (s) => s.delete(id))
  cache = null
  changed()
}

export async function exportRefs(): Promise<string> {
  const all = await listRefs()
  return JSON.stringify(all.map((r) => ({ ...r, contour: r.contour.map((v) => Math.round(v * 10) / 10) })))
}

export async function importRefs(json: string): Promise<number> {
  const list = JSON.parse(json) as MelodyRef[]
  let n = 0
  for (const r of list) {
    if (r && r.id && r.songId && Array.isArray(r.contour)) {
      await addRef(r)
      n++
    }
  }
  return n
}

/** Live list of references for React components. */
export function useRefs(): MelodyRef[] {
  const [refs, setRefs] = useState<MelodyRef[]>(cache ?? [])
  useEffect(() => {
    const load = () => listRefs().then(setRefs)
    load()
    listeners.add(load)
    return () => void listeners.delete(load)
  }, [])
  return refs
}
