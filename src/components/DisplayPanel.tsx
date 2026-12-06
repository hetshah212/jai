import { useEffect } from 'react'
import { DEFAULT_PREFS, useAccount } from '../lib/account'
import { SCRIPT_LABEL } from '../lib/labels'
import type { Script } from '../lib/script'
import { CUSTOM_ID, THEMES, paletteFor, type Palette } from '../lib/themes'
import { CloseIcon } from './Icons'

const SIZES = [
  { v: 0.9, label: 'Small' },
  { v: 1, label: 'Normal' },
  { v: 1.15, label: 'Large' },
  { v: 1.3, label: 'Extra large' },
]

const CUSTOM_FIELDS: { k: keyof Palette; label: string }[] = [
  { k: 'bg', label: 'Background' },
  { k: 'text', label: 'Text' },
  { k: 'accent', label: 'Buttons' },
  { k: 'highlight', label: 'Sung word' },
]

export default function DisplayPanel({ onClose }: { onClose: () => void }) {
  const { prefs, setSettings } = useAccount()
  const st = prefs.settings

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pickCustom = () => {
    // Start the custom theme from whatever is on screen now.
    setSettings({ theme: CUSTOM_ID, custom: st.theme === CUSTOM_ID ? st.custom : { ...paletteFor(st.theme, st.custom) } })
  }

  return (
    <div className="panel-backdrop" onClick={onClose}>
      <aside className="panel" role="dialog" aria-modal="true" aria-label="Display settings" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <h2>Display</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><CloseIcon /></button>
        </div>

        <section className="panel-sec">
          <h3>Text size</h3>
          <div className="size-row" role="group" aria-label="Text size">
            {SIZES.map((s) => (
              <button key={s.v} className={`size-opt ${Math.abs(st.uiScale - s.v) < 0.01 ? 'on' : ''}`} onClick={() => setSettings({ uiScale: s.v })}>
                <span style={{ fontSize: `${s.v * 1.1}rem` }}>Aa</span>
                <small>{s.label}</small>
              </button>
            ))}
          </div>
          <label className="slider-field">
            <span>Lyrics size</span>
            <span className="stepper">
              <button onClick={() => setSettings({ fontScale: Math.max(0.7, +(st.fontScale - 0.1).toFixed(2)) })} aria-label="Smaller lyrics">A−</button>
              <input type="range" min={0.7} max={2.5} step={0.05} value={st.fontScale} onChange={(e) => setSettings({ fontScale: Number(e.target.value) })} />
              <button onClick={() => setSettings({ fontScale: Math.min(2.5, +(st.fontScale + 0.1).toFixed(2)) })} aria-label="Bigger lyrics">A+</button>
            </span>
          </label>
          <p className="preview-line" style={{ fontSize: `${1.4 * st.fontScale}rem` }}>
            ॐ जय <mark>जगदीश</mark> हरे
          </p>
        </section>

        <section className="panel-sec">
          <h3>Colours</h3>
          <div className="themes">
            {THEMES.map((t) => (
              <button key={t.id} className={`theme ${st.theme === t.id ? 'on' : ''}`} onClick={() => setSettings({ theme: t.id })} aria-pressed={st.theme === t.id}>
                <span className="swatch" style={{ background: t.bg, color: t.text, borderColor: t.accent }}>
                  <span className="sw-text">Aa</span>
                  <span className="sw-dot" style={{ background: t.accent }} />
                  <span className="sw-hl" style={{ background: t.highlight }} />
                </span>
                <span>{t.name}</span>
              </button>
            ))}
            <button className={`theme ${st.theme === CUSTOM_ID ? 'on' : ''}`} onClick={pickCustom} aria-pressed={st.theme === CUSTOM_ID}>
              <span className="swatch custom-sw" style={{ background: st.custom.bg, color: st.custom.text }}>
                <span className="sw-text">+</span>
              </span>
              <span>My colours</span>
            </button>
          </div>
          {st.theme === CUSTOM_ID && (
            <div className="custom-grid">
              {CUSTOM_FIELDS.map((f) => (
                <label key={f.k} className="color-field">
                  <input type="color" value={st.custom[f.k]} onChange={(e) => setSettings({ custom: { ...st.custom, [f.k]: e.target.value } })} />
                  <span>{f.label}</span>
                </label>
              ))}
            </div>
          )}
        </section>

        <section className="panel-sec">
          <h3>Lyrics language</h3>
          <div className="seg wide" role="group" aria-label="Main script">
            {(['hi', 'gu', 'en'] as Script[]).map((s) => (
              <button key={s} className={st.script === s ? 'on' : ''} onClick={() => setSettings({ script: s, second: st.second === s ? 'none' : st.second })}>
                {SCRIPT_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="field">
            <span>Show underneath</span>
            <select value={st.second} onChange={(e) => setSettings({ second: e.target.value as Script | 'none' })}>
              <option value="none">Nothing</option>
              {(['hi', 'gu', 'en'] as Script[]).filter((s) => s !== st.script).map((s) => (
                <option key={s} value={s}>{SCRIPT_LABEL[s]}</option>
              ))}
            </select>
          </label>
        </section>

        <button
          className="btn ghost"
          onClick={() => {
            const d = DEFAULT_PREFS.settings
            setSettings({ theme: d.theme, uiScale: d.uiScale, fontScale: d.fontScale, script: d.script, second: d.second })
          }}
        >
          Reset to default
        </button>
      </aside>
    </div>
  )
}
