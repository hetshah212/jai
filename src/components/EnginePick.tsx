import { useAccount } from '../lib/account'
import { cloudAsrConfigured } from '../lib/asr'
import { effectiveEngine } from '../lib/hub'

export default function EnginePick() {
  const { prefs, setSettings } = useAccount()
  const current = effectiveEngine(prefs.settings.engine)
  return (
    <label className="lang-pick">
      Listening with
      <select value={current} onChange={(e) => setSettings({ engine: e.target.value as 'ai' | 'basic' })}>
        <option value="ai" disabled={!cloudAsrConfigured}>
          {cloudAsrConfigured ? 'Jai AI (best for crowds)' : 'Jai AI (not connected yet)'}
        </option>
        <option value="basic">Basic (browser)</option>
      </select>
    </label>
  )
}
