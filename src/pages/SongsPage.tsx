import { useMemo, useState } from 'react'
import { useAccount } from '../lib/account'
import { SONGS, songTitle } from '../lib/library'
import { gujaratiToDevanagari } from '../lib/script'
import { StarIcon } from '../components/Icons'

export default function SongsPage() {
  const { prefs, toggleFavorite } = useAccount()
  const [q, setQ] = useState('')
  const [onlyFav, setOnlyFav] = useState(false)
  const script = prefs.settings.script

  const list = useMemo(() => {
    const needle = gujaratiToDevanagari(q.trim().toLowerCase())
    return SONGS.filter((s) => (!onlyFav || prefs.favorites.includes(s.id)) && (!needle || s.searchText.includes(needle)))
  }, [q, onlyFav, prefs.favorites])

  return (
    <section className="songs">
      <div className="songs-head">
        <h1>Songs</h1>
        <p className="lead">Tap a song to see the words. Tap ★ to keep it in your favourites.</p>
        <div className="row">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, deity or first line" aria-label="Search songs" />
          <button className={`chip ${onlyFav ? 'on' : ''}`} onClick={() => setOnlyFav(!onlyFav)} aria-pressed={onlyFav}><StarIcon on={onlyFav} /> Favourites</button>
        </div>
      </div>
      <ul className="song-list">
        {list.map((s, i) => (
          <li key={s.id}>
            <a href={`#/song/${s.id}`} className="song-card">
              <span className="num">{SONGS.indexOf(s) + 1 || i + 1}</span>
              <span className="song-main">
                <span className="song-title">{songTitle(s, script)}</span>
                <span className="song-meta">
                  {script !== 'en' && <>{s.title.en} · </>}
                  {s.kind} · {s.deity}
                </span>
                <span className="song-first">{s.firstLine[script]}</span>
              </span>
            </a>
            <button
              className={`star ${prefs.favorites.includes(s.id) ? 'on' : ''}`}
              aria-label={prefs.favorites.includes(s.id) ? 'Remove from favourites' : 'Add to favourites'}
              onClick={() => toggleFavorite(s.id)}
            >
              <StarIcon on={prefs.favorites.includes(s.id)} />
            </button>
          </li>
        ))}
        {!list.length && <li className="empty">No songs match. More songs are coming.</li>}
      </ul>
    </section>
  )
}
