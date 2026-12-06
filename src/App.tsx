import { useEffect, useState } from 'react'
import { AccountProvider, useAccount } from './lib/account'
import { HubProvider, useHub } from './lib/hub'
import { useRoute } from './lib/route'
import { applyPalette, paletteFor } from './lib/themes'
import ListenPage from './pages/ListenPage'
import SongsPage from './pages/SongsPage'
import SongPage from './pages/SongPage'
import AccountPage from './pages/AccountPage'
import AdminPage from './pages/AdminPage'
import DisplayPanel from './components/DisplayPanel'
import { ListIcon, MicIcon, TextIcon, UserIcon } from './components/Icons'

function Shell() {
  const route = useRoute()
  const { user, prefs } = useAccount()
  const hub = useHub()
  const [panel, setPanel] = useState(false)
  const page = route.path[0] ?? 'listen'
  const { theme, custom, uiScale } = prefs.settings

  useEffect(() => applyPalette(paletteFor(theme, custom), uiScale), [theme, custom, uiScale])

  // Song pages can open the display panel too.
  useEffect(() => {
    const open = () => setPanel(true)
    window.addEventListener('jai:display', open)
    return () => window.removeEventListener('jai:display', open)
  }, [])

  const tabs = [
    { href: '#/', id: 'listen', label: 'Listen', icon: <MicIcon />, active: page === 'listen' || !['songs', 'song', 'account', 'lab', 'admin'].includes(page) },
    { href: '#/songs', id: 'songs', label: 'Songs', icon: <ListIcon />, active: page === 'songs' || page === 'song' },
    { href: '#/account', id: 'account', label: user ? user.name.split(' ')[0] || 'Account' : 'Sign in', icon: <UserIcon />, active: page === 'account' || page === 'lab' || page === 'admin' },
  ]

  const links = (cls: string) => (
    <nav className={cls} aria-label="Main">
      {tabs.map((t) => (
        <a key={t.id} href={t.href} className={t.active ? 'active' : ''} aria-current={t.active ? 'page' : undefined}>
          {t.icon}
          <span>{t.label}</span>
          {t.id === 'listen' && hub.listening ? <span className="live-dot" aria-label="listening" /> : null}
        </a>
      ))}
    </nav>
  )

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand" aria-label="Jai home">
          <span className="brand-mark">ॐ</span>
          <span>Jai</span>
        </a>
        {links('nav')}
        <button className="display-btn" onClick={() => setPanel(true)} aria-label="Text size and colours">
          <TextIcon />
          <span>Text &amp; colours</span>
        </button>
      </header>
      <main>
        {page === 'songs' && <SongsPage />}
        {page === 'song' && <SongPage key={route.path[1]} id={route.path[1]} query={route.query} />}
        {page === 'account' && <AccountPage />}
        {page === 'admin' && <AdminPage tab={route.path[1]} />}
        {page === 'lab' && <AdminPage tab="lab" />}
        {!['songs', 'song', 'account', 'lab', 'admin'].includes(page) && <ListenPage />}
      </main>
      {links('tabbar')}
      {panel && <DisplayPanel onClose={() => setPanel(false)} />}
    </div>
  )
}

export default function App() {
  return (
    <AccountProvider>
      <HubProvider>
        <Shell />
      </HubProvider>
    </AccountProvider>
  )
}
