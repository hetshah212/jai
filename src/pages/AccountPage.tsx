import { useState } from 'react'
import { useAccount } from '../lib/account'
import { SONGS_BY_ID, songTitle } from '../lib/library'

export default function AccountPage() {
  const { user, ready, cloud, prefs, signInEmail, signInGoogle, signOut } = useAccount()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const script = prefs.settings.script

  if (!ready) return <section className="account"><p>Loading…</p></section>

  if (!user) {
    return (
      <section className="account">
        <h1>Sign in</h1>
        <p className="lead">Singing along works without an account. Sign in to keep your favourites, recently sung songs and display settings on every device.</p>
        <form
          className="card form"
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            setMsg(null)
            try {
              setMsg(await signInEmail(email.trim(), name.trim()))
            } catch (err) {
              setMsg((err as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <label>
            Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </label>
          <button className="btn primary" disabled={busy}>{cloud ? 'Email me a sign-in link' : 'Sign in'}</button>
          {cloud && (
            <button type="button" className="btn" onClick={() => signInGoogle().catch((e) => setMsg(e.message))}>
              Continue with Google
            </button>
          )}
          {msg && <p className="notice slim">{msg}</p>}
          {!cloud && <p className="fine">Demo mode: your account is kept on this device only. Connect Supabase to sync accounts across devices.</p>}
        </form>
        <p className="fine"><a href="#/admin">Admin</a></p>
      </section>
    )
  }

  return (
    <section className="account">
      <h1>Namaste, {user.name || user.email}</h1>
      <p className="lead">{user.email}{!cloud && ' · demo account on this device'}</p>

      <div className="card">
        <h2>Text size and colours</h2>
        <p className="fine">Your choices are saved to your account.</p>
        <button className="btn primary" onClick={() => window.dispatchEvent(new Event('jai:display'))}>Change text size and colours</button>
      </div>

      <div className="card">
        <h2>Favourites</h2>
        {prefs.favorites.length ? (
          <ul className="plain">
            {prefs.favorites.map((id) => SONGS_BY_ID.get(id)).filter(Boolean).map((s) => (
              <li key={s!.id}><a href={`#/song/${s!.id}`}>{songTitle(s!, script)}</a></li>
            ))}
          </ul>
        ) : (
          <p className="fine">Tap ★ on a song to keep it here.</p>
        )}
      </div>

      <div className="card">
        <h2>Recently sung</h2>
        {prefs.history.length ? (
          <ul className="plain">
            {prefs.history.slice(0, 10).map((h) => {
              const s = SONGS_BY_ID.get(h.songId)
              return s ? (
                <li key={h.songId}>
                  <a href={`#/song/${s.id}`}>{songTitle(s, script)}</a>
                  <span className="fine"> · {new Date(h.at).toLocaleDateString()}</span>
                </li>
              ) : null
            })}
          </ul>
        ) : (
          <p className="fine">Songs you open appear here.</p>
        )}
      </div>

      <button className="btn" onClick={() => signOut()}>Sign out</button>
      <p className="fine"><a href="#/admin">Admin</a></p>
    </section>
  )
}
