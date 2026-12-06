// Sign-in and per-user data (favourites, history, settings).
// With VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY set, accounts live in Supabase
// (email magic link or Google). Without them the app runs in demo mode and keeps
// the account on this device only.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Script } from './script'
import type { Palette } from './themes'

export interface Settings {
  script: Script
  second: Script | 'none'
  fontScale: number
  listenLang: 'hi-IN' | 'gu-IN' | 'en-IN'
  theme: string
  custom: Palette
  uiScale: number
  /** Speed each song was last sung at here (words per second), by song id. */
  tempos: Record<string, number>
  /** Listening engine: AI (noise cleanup + Whisper), basic (browser), or auto. */
  engine: 'auto' | 'ai' | 'basic'
  /** "Repeat after leader" (call and response) on or off, by song id; unset = the song's default. */
  repeat: Record<string, boolean>
  /** Words-per-second per clap-per-minute, learned at re-sync, by song id (clap pace as a speed hint). */
  clapRatio: Record<string, number>
}

export interface HistoryItem { songId: string; at: string }

export interface Prefs {
  settings: Settings
  favorites: string[]
  history: HistoryItem[]
}

export interface User { id: string; email: string; name: string }

export const DEFAULT_PREFS: Prefs = {
  settings: {
    script: 'hi',
    second: 'en',
    fontScale: 1,
    listenLang: 'hi-IN',
    theme: 'marigold',
    custom: { bg: '#fffaf2', text: '#2b1b12', accent: '#d9540b', highlight: '#ffc93c' },
    uiScale: 1,
    tempos: {},
    engine: 'auto',
    repeat: {},
    clapRatio: {},
  },
  favorites: [],
  history: [],
}

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined
const KEY_ = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
export const cloudAuth = !!(URL_ && KEY_)

let client: Promise<SupabaseClient> | null = null
export function supabase(): Promise<SupabaseClient> {
  client ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(URL_!, KEY_!))
  return client
}

const LOCAL_USER = 'jai.user'
export const LOCAL_USERS = 'jai.users'
export interface LocalUserRow extends User { created: string; lastSeen: string }

function registerLocalUser(u: User) {
  let list: LocalUserRow[] = []
  try {
    list = JSON.parse(localStorage.getItem(LOCAL_USERS) ?? '[]')
  } catch {
    list = []
  }
  const now = new Date().toISOString()
  const old = list.find((x) => x.id === u.id)
  list = [{ ...u, created: old?.created ?? now, lastSeen: now }, ...list.filter((x) => x.id !== u.id)]
  localStorage.setItem(LOCAL_USERS, JSON.stringify(list))
}
const prefsKey = (uid: string | null) => `jai.prefs.${uid ?? 'guest'}`

function readLocal<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? { ...fallback, ...JSON.parse(v) } : fallback
  } catch {
    return fallback
  }
}

interface AccountCtx {
  user: User | null
  ready: boolean
  prefs: Prefs
  cloud: boolean
  signInEmail(email: string, name?: string): Promise<string>
  signInGoogle(): Promise<void>
  signOut(): Promise<void>
  setSettings(p: Partial<Settings>): void
  toggleFavorite(songId: string): void
  addHistory(songId: string): void
}

const Ctx = createContext<AccountCtx | null>(null)

export function AccountProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  const [prefs, setPrefs] = useState<Prefs>(() => {
    const p = readLocal(prefsKey(null), DEFAULT_PREFS)
    return { ...p, settings: { ...DEFAULT_PREFS.settings, ...p.settings } }
  })
  const saveTimer = useRef<number | undefined>(undefined)

  // Load the signed-in user.
  useEffect(() => {
    if (!cloudAuth) {
      const u = readLocal<User | null>(LOCAL_USER, null)
      setUser(u && u.id ? u : null)
      setReady(true)
      return
    }
    let unsub = () => {}
    supabase().then((sb) => {
      const toUser = (s: { user: { id: string; email?: string; user_metadata?: Record<string, string> } } | null): User | null =>
        s ? { id: s.user.id, email: s.user.email ?? '', name: s.user.user_metadata?.full_name ?? s.user.email?.split('@')[0] ?? '' } : null
      sb.auth.getSession().then(({ data }) => {
        setUser(toUser(data.session))
        setReady(true)
      })
      const { data } = sb.auth.onAuthStateChange((_e, session) => setUser(toUser(session)))
      unsub = () => data.subscription.unsubscribe()
    })
    return () => unsub()
  }, [])

  // Load this user's prefs.
  useEffect(() => {
    if (!ready) return
    const local = readLocal(prefsKey(user?.id ?? null), DEFAULT_PREFS)
    setPrefs({ ...local, settings: { ...DEFAULT_PREFS.settings, ...local.settings } })
    if (cloudAuth && user) {
      supabase().then(async (sb) => {
        const { data } = await sb.from('profiles').select('settings, favorites, history').eq('id', user.id).maybeSingle()
        if (data) {
          setPrefs({
            settings: { ...DEFAULT_PREFS.settings, ...(data.settings ?? {}) },
            favorites: data.favorites ?? [],
            history: data.history ?? [],
          })
        }
      })
    }
  }, [user, ready])

  const update = useCallback(
    (fn: (p: Prefs) => Prefs) => {
      setPrefs((old) => {
        const next = fn(old)
        localStorage.setItem(prefsKey(user?.id ?? null), JSON.stringify(next))
        if (cloudAuth && user) {
          window.clearTimeout(saveTimer.current)
          saveTimer.current = window.setTimeout(() => {
            supabase().then((sb) =>
              sb.from('profiles').upsert({ id: user.id, display_name: user.name, ...next, updated_at: new Date().toISOString() }),
            )
          }, 800)
        }
        return next
      })
    },
    [user],
  )

  const value = useMemo<AccountCtx>(
    () => ({
      user,
      ready,
      prefs,
      cloud: cloudAuth,
      async signInEmail(email, name) {
        if (cloudAuth) {
          const sb = await supabase()
          const { error } = await sb.auth.signInWithOtp({
            email,
            options: { emailRedirectTo: window.location.origin + window.location.pathname, data: name ? { full_name: name } : undefined },
          })
          if (error) throw error
          return `We sent a sign-in link to ${email}. Open it on this device.`
        }
        const u: User = { id: 'local-' + email.toLowerCase(), email, name: name || email.split('@')[0] }
        localStorage.setItem(LOCAL_USER, JSON.stringify(u))
        registerLocalUser(u)
        // Carry guest favourites and settings over to the new account.
        const guest = readLocal(prefsKey(null), DEFAULT_PREFS)
        const existing = localStorage.getItem(prefsKey(u.id))
        if (!existing) localStorage.setItem(prefsKey(u.id), JSON.stringify(guest))
        setUser(u)
        return `Signed in as ${u.name}.`
      },
      async signInGoogle() {
        if (!cloudAuth) throw new Error('Google sign-in needs the Supabase keys to be set up.')
        const sb = await supabase()
        await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin + window.location.pathname } })
      },
      async signOut() {
        if (cloudAuth) await (await supabase()).auth.signOut()
        localStorage.removeItem(LOCAL_USER)
        setUser(null)
      },
      setSettings: (s) => update((p) => ({ ...p, settings: { ...p.settings, ...s } })),
      toggleFavorite: (id) =>
        update((p) => ({
          ...p,
          favorites: p.favorites.includes(id) ? p.favorites.filter((f) => f !== id) : [...p.favorites, id],
        })),
      addHistory: (id) =>
        update((p) => ({
          ...p,
          history: [{ songId: id, at: new Date().toISOString() }, ...p.history.filter((h) => h.songId !== id)].slice(0, 30),
        })),
    }),
    [user, ready, prefs, update],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAccount(): AccountCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useAccount outside AccountProvider')
  return c
}
