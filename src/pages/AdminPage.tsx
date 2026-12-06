// Admin panel: songs and lyrics, tune references, test lab, users.
import { useEffect, useMemo, useState } from 'react'
import { adminChangePassword, adminLogin, adminLogout, adminMustChange, adminSignedIn, passwordProblem } from '../lib/admin'
import { cloudAuth, LOCAL_USERS, supabase, type LocalUserRow } from '../lib/account'
import { cloudAsrConfigured } from '../lib/asr'
import { BUILT_IN_IDS, CUSTOM_SONGS_KEY, readCustomSongs, SONGS, SONGS_BY_ID } from '../lib/library'
import { processFile, SAMPLE_RATE } from '../lib/audio'
import { LISTEN_MODES, saveConfig, useConfig } from '../lib/config'
import { fingerprint, packPrint } from '../lib/fingerprint'
import { contourTimed, type MelodyRef } from '../lib/melody'
import { addRef, deleteRef, exportRefs, importRefs, useRefs } from '../lib/refStore'
import { splitWords } from '../lib/script'
import { SONG_SOURCES, type SongSource } from '../data/songs'
import { go } from '../lib/route'
import LabPage from './LabPage'
import AddRecording from '../components/AddRecording'

type Tab = 'overview' | 'listening' | 'songs' | 'tunes' | 'lab' | 'users' | 'account'
const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'listening', label: 'Listening' },
  { id: 'songs', label: 'Songs & lyrics' },
  { id: 'tunes', label: 'Reference recordings' },
  { id: 'lab', label: 'Test lab' },
  { id: 'users', label: 'Users' },
  { id: 'account', label: 'Admin password' },
]

export default function AdminPage({ tab }: { tab?: string }) {
  const [who, setWho] = useState<string | null>(adminSignedIn())
  const [mustChange, setMustChange] = useState<boolean | null>(null)

  useEffect(() => {
    if (who) adminMustChange().then(setMustChange)
  }, [who])

  if (!who) return <AdminLogin onIn={(u, mc) => { setWho(u); setMustChange(mc) }} />
  if (mustChange) return <ChangePassword username={who} forced onDone={(u) => { setWho(u); setMustChange(false) }} />
  if (mustChange === null) return <section className="admin"><p>Loading…</p></section>

  const current = (TABS.find((t) => t.id === tab)?.id ?? 'overview') as Tab
  return (
    <section className="admin">
      <div className="admin-head">
        <h1>Admin</h1>
        <span className="fine">Signed in as {who}</span>
        <button className="btn ghost" onClick={() => { adminLogout(); setWho(null) }}>Sign out</button>
      </div>
      <nav className="admin-tabs" aria-label="Admin sections">
        {TABS.map((t) => (
          <a key={t.id} href={`#/admin/${t.id}`} className={current === t.id ? 'on' : ''}>{t.label}</a>
        ))}
      </nav>
      {current === 'overview' && <Overview />}
      {current === 'listening' && <ListeningAdmin />}
      {current === 'songs' && <SongsAdmin />}
      {current === 'tunes' && <TunesAdmin />}
      {current === 'lab' && <LabPage />}
      {current === 'users' && <UsersAdmin />}
      {current === 'account' && <ChangePassword username={who} onDone={setWho} />}
    </section>
  )
}

function AdminLogin({ onIn }: { onIn: (u: string, mustChange: boolean) => void }) {
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  return (
    <section className="account">
      <h1>Admin sign-in</h1>
      <form
        className="card form"
        onSubmit={async (e) => {
          e.preventDefault()
          const r = await adminLogin(u, p)
          if (r.ok) onIn(u.trim(), r.mustChange)
          else setErr('Wrong username or password.')
        }}
      >
        <label>Username<input value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" /></label>
        <label>Password<input type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" /></label>
        <button className="btn primary">Sign in</button>
        {err && <p className="notice slim">{err}</p>}
        <p className="fine">First time: username <b>admin</b>, password <b>admin</b>. You'll be asked to choose a new password straight away.</p>
      </form>
    </section>
  )
}

function ChangePassword({ username, forced, onDone }: { username: string; forced?: boolean; onDone: (u: string) => void }) {
  const [user, setUser] = useState(username)
  const [cur, setCur] = useState(forced ? 'admin' : '')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [msg, setMsg] = useState('')
  const problem = next ? passwordProblem(user, next) : null
  return (
    <section className="account">
      <h1>{forced ? 'Choose a new admin password' : 'Admin password'}</h1>
      {forced && <p className="notice">The default admin/admin login is only for first setup. Choose your own password to continue.</p>}
      <form
        className="card form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (next !== again) return setMsg("The new passwords don't match.")
          const err = await adminChangePassword(user, cur, next)
          if (err) setMsg(err)
          else {
            setMsg('Password changed.')
            onDone(user.trim())
          }
        }}
      >
        <label>Username<input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" /></label>
        {!forced && <label>Current password<input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></label>}
        <label>New password<input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></label>
        <label>New password again<input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" /></label>
        {problem && <p className="fine">{problem}</p>}
        <button className="btn primary" disabled={!!problem || !next}>Save password</button>
        {msg && <p className="notice slim">{msg}</p>}
      </form>
      <p className="fine">This admin login is stored in this browser for testing. Before a public launch, admin access moves to the server with proper accounts.</p>
    </section>
  )
}

function Overview() {
  const config = useConfig()
  const refs = useRefs()
  const custom = readCustomSongs()
  const perSong = (id: string) => refs.filter((r) => r.songId === id).length
  const ready = SONGS.filter((s) => perSong(s.id) >= 2).length
  return (
    <div className="admin-grid">
      <div className="card stat-card"><small>Songs</small><b>{SONGS.length}</b><span className="fine">{custom.songs.length} edited or added here</span></div>
      <div className="card stat-card"><small>Songs with 2+ reference recordings</small><b>{ready} of {SONGS.length}</b><span className="fine">{refs.length} references in total</span></div>
      <div className="card stat-card"><small>Listening</small><b>{LISTEN_MODES.find((m) => m.id === config.listenMode)?.name}</b><span className="fine">{config.cloudAi && cloudAsrConfigured ? 'Paid AI words on' : 'Free: everything on the phone'}</span></div>
      <div className="card stat-card"><small>Accounts</small><b>{cloudAuth ? 'Supabase' : 'Demo (this device)'}</b><span className="fine">{cloudAuth ? 'Synced across devices' : 'Connect Supabase to sync'}</span></div>
      <div className="card wide">
        <h2>Before going public</h2>
        <ul className="plain checklist">
          <li>Move admin sign-in to the server (the login here is for testing only).</li>
          <li>Have a pandit check every song's lyrics.</li>
          <li>Add 2–3 reference recordings for every song.</li>
          <li>Connect accounts (Supabase) and test in a real temple.</li>
        </ul>
      </div>
    </div>
  )
}

/* ---------------- Listening ---------------- */

function ListeningAdmin() {
  const config = useConfig()
  return (
    <div className="lab">
      <div className="card form">
        <h2>How the Listen button works</h2>
        <p className="fine">This applies to everyone using the app.</p>
        <div className="mode-pick" role="radiogroup" aria-label="Listening mode">
          {LISTEN_MODES.map((m) => (
            <label key={m.id} className={`mode-opt ${config.listenMode === m.id ? 'on' : ''}`}>
              <input type="radio" name="listen-mode" checked={config.listenMode === m.id} onChange={() => saveConfig({ listenMode: m.id })} />
              <span>
                <b>{m.name}</b>
                <span className="fine">{m.help}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
      <div className="card form">
        <h2>Free or paid listening</h2>
        <p className="fine">
          By default Jai costs nothing to run. On the phone it matches the tune, recognises recordings played on speakers (like Shazam), filters clapping and uses the
          browser's own free speech recognition for the words.
        </p>
        <label className="check">
          <input type="checkbox" checked={config.cloudAi} disabled={!cloudAsrConfigured} onChange={(e) => saveConfig({ cloudAi: e.target.checked })} />
          <span>
            <b>Use paid AI for the words (Whisper)</b>: hears crowd singing better, about $0.0005 per song.
            {!cloudAsrConfigured && ' Needs the listening server to be set up first.'}
          </span>
        </label>
      </div>
    </div>
  )
}

/* ---------------- Songs & lyrics ---------------- */

const EMPTY: SongSource = { id: '', title: { en: '', hi: '' }, deity: '', kind: 'Bhajan', tempo: 1, author: 'Traditional', meaning: '', lines: [] }

function saveCustom(update: (c: ReturnType<typeof readCustomSongs>) => void) {
  const c = readCustomSongs()
  update(c)
  localStorage.setItem(CUSTOM_SONGS_KEY, JSON.stringify(c))
}

function lyricProblems(text: string): string[] {
  const out: string[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line === '--') return
    const [hi, en] = line.replace(/^\*/, '').split('|')
    if (en === undefined) return out.push(`Line ${i + 1}: add " | " and the English letters.`)
    const a = splitWords(hi).length
    const b = splitWords(en).length
    if (a !== b) out.push(`Line ${i + 1}: ${a} Hindi words but ${b} English words; they must match one to one.`)
  })
  return out
}

function SongsAdmin() {
  const [editing, setEditing] = useState<SongSource | null>(null)
  const custom = readCustomSongs()
  return editing ? (
    <SongEditor song={editing} onClose={() => setEditing(null)} />
  ) : (
    <div className="card">
      <div className="row between">
        <h2>Songs and lyrics</h2>
        <button className="btn primary" onClick={() => setEditing({ ...EMPTY })}>Add a song</button>
      </div>
      <ul className="plain admin-list">
        {SONGS.map((s) => (
          <li key={s.id}>
            <span>
              <b>{s.title.en}</b> <span className="fine">· {s.deity} · {s.words.length} words · {s.tempo} words/s{s.callResponse ? " · call and response" : ""}</span>
              {custom.songs.some((c) => c.id === s.id) && <span className="tag">{BUILT_IN_IDS.has(s.id) ? 'edited' : 'added'}</span>}
            </span>
            <span className="row">
              <button className="btn" onClick={() => setEditing(sourceOf(s.id))}>Edit</button>
              <button className="btn ghost" onClick={() => go(`song/${s.id}`)}>View</button>
            </span>
          </li>
        ))}
      </ul>
      <ImportExport
        label="songs"
        exportText={() => JSON.stringify(readCustomSongs(), null, 1)}
        importText={(t) => {
          const v = JSON.parse(t)
          if (!Array.isArray(v.songs)) throw new Error('Not a Jai songs file.')
          localStorage.setItem(CUSTOM_SONGS_KEY, JSON.stringify({ songs: v.songs, deleted: v.deleted ?? [] }))
          window.location.reload()
          return v.songs.length
        }}
      />
    </div>
  )
}

function sourceOf(id: string): SongSource {
  return readCustomSongs().songs.find((s) => s.id === id) ?? SONG_SOURCES.find((s) => s.id === id) ?? { ...EMPTY }
}

function SongEditor({ song, onClose }: { song: SongSource; onClose: () => void }) {
  const isNew = !song.id
  const [s, setS] = useState<SongSource>(song)
  const [lyrics, setLyrics] = useState(song.lines.join('\n'))
  const problems = useMemo(() => lyricProblems(lyrics), [lyrics])
  const set = <K extends keyof SongSource>(k: K, v: SongSource[K]) => setS({ ...s, [k]: v })

  const save = () => {
    const id = s.id || s.title.en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (!id || !s.title.hi || !lyrics.trim()) return alertBox('Add an English title, a Hindi title and the lyrics.')
    if (isNew && SONGS_BY_ID.has(id)) return alertBox('A song with this name already exists.')
    const lines = lyrics.split('\n').map((l) => l.trim()).filter(Boolean)
    saveCustom((c) => {
      c.songs = [...c.songs.filter((x) => x.id !== id), { ...s, id, lines }]
      c.deleted = c.deleted.filter((d) => d !== id)
    })
    window.location.reload()
  }

  return (
    <div className="card form">
      <h2>{isNew ? 'Add a song' : `Edit ${song.title.en}`}</h2>
      <div className="grid2">
        <label>English title<input value={s.title.en} onChange={(e) => set('title', { ...s.title, en: e.target.value })} /></label>
        <label>Hindi title<input value={s.title.hi} onChange={(e) => set('title', { ...s.title, hi: e.target.value })} /></label>
        <label>Deity<input value={s.deity} onChange={(e) => set('deity', e.target.value)} /></label>
        <label>
          Type
          <select value={s.kind} onChange={(e) => set('kind', e.target.value as SongSource['kind'])}>
            {['Aarti', 'Bhajan', 'Stotra', 'Dhun'].map((k) => <option key={k}>{k}</option>)}
          </select>
        </label>
        <label>Author or origin<input value={s.author} onChange={(e) => set('author', e.target.value)} /></label>
        <label>Usual speed (words per second)<input type="number" step="0.1" min="0.4" max="3" value={s.tempo} onChange={(e) => set('tempo', Number(e.target.value))} /></label>
      </div>
      <label className="check">
        <input type="checkbox" checked={!!s.callResponse} onChange={(e) => set('callResponse', e.target.checked)} />
        <span><b>Call and response</b>: usually a leader sings each line and everyone repeats it. Turns on "Repeat after leader" for this song (people can still switch it off).</span>
      </label>
      <label>Meaning in English<textarea rows={3} value={s.meaning} onChange={(e) => set('meaning', e.target.value)} /></label>
      <label>
        Lyrics
        <span className="fine">One line per row: Hindi (Devanagari) | English letters, with the same number of words on both sides. A row with -- starts a new verse; start a row with * for the refrain. Gujarati is made automatically.</span>
        <textarea rows={14} className="mono" value={lyrics} onChange={(e) => setLyrics(e.target.value)} placeholder={'*ॐ जय जगदीश हरे, स्वामी जय जगदीश हरे। | Om jai jagdish hare, swami jai jagdish hare.\n--\nजो ध्यावे फल पावे | Jo dhyave phal pave'} />
      </label>
      {problems.length > 0 && (
        <ul className="notice slim plain">{problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      <p className="fine">Only add texts that are traditional or that you have permission to use. Saved songs are kept in this browser until accounts are connected; use Export to move them.</p>
      <div className="row">
        <button className="btn primary" disabled={problems.length > 0} onClick={save}>Save song</button>
        <button className="btn" onClick={onClose}>Cancel</button>
        {!isNew && BUILT_IN_IDS.has(song.id) && readCustomSongs().songs.some((c) => c.id === song.id) && (
          <button className="btn ghost" onClick={() => { saveCustom((c) => { c.songs = c.songs.filter((x) => x.id !== song.id) }); window.location.reload() }}>
            Undo my edits
          </button>
        )}
        {!isNew && (
          <button
            className="btn ghost danger"
            onClick={() => {
              if (!window.confirm?.(`Hide ${song.title.en} from the app?`)) return
              saveCustom((c) => { c.deleted = [...new Set([...c.deleted, song.id])] })
              window.location.reload()
            }}
          >
            Remove song
          </button>
        )}
      </div>
    </div>
  )
}

function alertBox(msg: string) {
  window.alert?.(msg)
}

/* ---------------- Tune references ---------------- */

function TunesAdmin() {
  const refs = useRefs()
  const [songId, setSongId] = useState(SONGS[0]?.id ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [label, setLabel] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  const add = async () => {
    setBusy(true)
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i]
        setStatus(`Reading the tune of ${f.name} (${i + 1} of ${files.length})…`)
        const { raw } = await processFile(f, false, 600)
        const { contour, frames } = contourTimed(raw, SAMPLE_RATE)
        setStatus(`Making the Shazam-style fingerprint of ${f.name}…`)
        await new Promise((r) => setTimeout(r, 0))
        const print = packPrint(fingerprint(raw, SAMPLE_RATE))
        if (contour.length < 50) {
          setStatus(`${f.name}: not enough clear singing to learn the tune.`)
          continue
        }
        const ref: MelodyRef = {
          id: `${songId}-${Date.now()}-${i}`,
          songId,
          name: label || f.name.replace(/\.[^.]+$/, ''),
          contour: Array.from(contour, (v) => Math.round(v * 10) / 10),
          frames: Array.from(frames),
          seconds: raw.length / SAMPLE_RATE,
          added: new Date().toISOString(),
          print,
        }
        await addRef(ref)
      }
      setStatus(`Added. Jai can now recognise ${SONGS_BY_ID.get(songId)?.title.en} by its tune, and this exact recording when it is played.`)
      setFiles([])
      setLabel('')
    } catch (e) {
      setStatus(`Could not read that file: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lab">
      <div className="card form">
        <h2>Add a reference recording</h2>
        <p className="fine">
          This is what makes Jai accurate. Record a song while it is sung, and tap the big button each time a new line starts. Jai learns the tune and
          follows the singers line by line. Two or three recordings per song work best. Only the tune's shape and line times are kept, not the audio.
        </p>
        <label>
          Song
          <select value={songId} onChange={(e) => setSongId(e.target.value)}>
            {SONGS.map((s) => <option key={s.id} value={s.id}>{s.title.en} ({refs.filter((r) => r.songId === s.id).length} so far)</option>)}
          </select>
        </label>
        {SONGS_BY_ID.get(songId) && <AddRecording song={SONGS_BY_ID.get(songId)!} />}
        <details className="bulk">
          <summary>Add several files at once (without line times)</summary>
          <label>
            Recordings
            <input type="file" accept="audio/*,video/*" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          </label>
          <label>Label (optional)<input value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <button className="btn primary" disabled={!files.length || busy} onClick={add}>{busy ? 'Working…' : `Add ${files.length || ''} reference${files.length === 1 ? '' : 's'}`}</button>
          {status && <p className="fine" role="status">{status}</p>}
        </details>
      </div>

      <div className="card">
        <h2>Recordings by song</h2>
        <ul className="plain admin-list">
          {SONGS.map((s) => {
            const mine = refs.filter((r) => r.songId === s.id)
            return (
              <li key={s.id} className="ref-row">
                <span>
                  <b>{s.title.en}</b>{' '}
                  <span className={`tag ${mine.length >= 2 ? 'good' : ''}`}>{mine.length} of 3</span>
                </span>
                <span className="ref-items">
                  {mine.map((r) => (
                    <span key={r.id} className="chip small">
                      {r.name} · {Math.round(r.seconds / 60) || '<1'} min{r.marks?.length ? ` · ${r.marks.length} lines timed` : ' · no line times'}{r.print?.length ? '' : ' · tune only'}
                      <button aria-label={`Delete ${r.name}`} onClick={() => deleteRef(r.id)}>×</button>
                    </span>
                  ))}
                </span>
              </li>
            )
          })}
        </ul>
        <ImportExport label="tune references" exportText={exportRefs} importText={importRefs} />
      </div>
    </div>
  )
}

/* ---------------- Users ---------------- */

function UsersAdmin() {
  const [rows, setRows] = useState<{ id: string; name: string; email: string; lastSeen: string }[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    if (cloudAuth) {
      supabase().then(async (sb) => {
        const { data, error } = await sb.from('profiles').select('id, display_name, updated_at').order('updated_at', { ascending: false }).limit(500)
        if (error) setNote('Could not load users. Admins need read access to profiles (see supabase/schema.sql).')
        else setRows((data ?? []).map((d) => ({ id: d.id, name: d.display_name ?? '', email: '', lastSeen: d.updated_at })))
      })
    } else {
      try {
        setRows((JSON.parse(localStorage.getItem(LOCAL_USERS) ?? '[]') as LocalUserRow[]).map((u) => ({ id: u.id, name: u.name, email: u.email, lastSeen: u.lastSeen })))
      } catch {
        setRows([])
      }
      setNote('Demo mode: these are the accounts that signed in on this device. Connect Supabase to see everyone.')
    }
  }, [])
  const remove = (id: string) => {
    if (cloudAuth) return
    const list = (JSON.parse(localStorage.getItem(LOCAL_USERS) ?? '[]') as LocalUserRow[]).filter((u) => u.id !== id)
    localStorage.setItem(LOCAL_USERS, JSON.stringify(list))
    localStorage.removeItem(`jai.prefs.${id}`)
    setRows(rows.filter((r) => r.id !== id))
  }
  return (
    <div className="card">
      <h2>Users</h2>
      {note && <p className="fine">{note}</p>}
      {rows.length ? (
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Last seen</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>{r.email || '—'}</td>
                <td>{new Date(r.lastSeen).toLocaleDateString()}</td>
                <td>{!cloudAuth && <button className="btn ghost" onClick={() => remove(r.id)}>Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="fine">No users yet.</p>
      )}
    </div>
  )
}

/* ---------------- shared ---------------- */

function ImportExport({ label, exportText, importText }: { label: string; exportText: () => string | Promise<string>; importText: (t: string) => number | Promise<number> }) {
  const [msg, setMsg] = useState('')
  return (
    <div className="row impexp">
      <button
        className="btn"
        onClick={async () => {
          const text = await exportText()
          const a = document.createElement('a')
          a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
          a.download = `jai-${label.replace(/\s+/g, '-')}.json`
          a.click()
          try {
            await navigator.clipboard.writeText(text)
            setMsg('Exported (also copied to the clipboard).')
          } catch {
            setMsg('Exported.')
          }
        }}
      >
        Export {label}
      </button>
      <label className="btn">
        Import {label}
        <input
          type="file"
          accept="application/json,.json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            try {
              const n = await importText(await f.text())
              setMsg(`Imported ${n} ${label}.`)
            } catch (err) {
              setMsg(`Could not import: ${(err as Error).message}`)
            }
          }}
        />
      </label>
      {msg && <span className="fine">{msg}</span>}
    </div>
  )
}
