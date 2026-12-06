// Admin: add a reference recording for a song, made easy on a phone.
// Record it live (or upload a file), and tap a big button each time a new line starts.
// Jai keeps the tune's shape, its fingerprint and the line times, never the audio.
import { useEffect, useRef, useState } from 'react'
import type { Song } from '../lib/library'
import { processFile, recordMic, SAMPLE_RATE, unlockAudio, type LiveRecording } from '../lib/audio'
import { contourTimed, type LineMark, type MelodyRef } from '../lib/melody'
import { fingerprint, packPrint } from '../lib/fingerprint'
import { addRef } from '../lib/refStore'

type Step = 'pick' | 'recording' | 'file' | 'saving'

export default function AddRecording({ song }: { song: Song }) {
  const [step, setStep] = useState<Step>('pick')
  const [marks, setMarks] = useState<LineMark[]>([])
  const [status, setStatus] = useState('')
  const [label, setLabel] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [fileUrl, setFileUrl] = useState('')
  const [, setTick] = useState(0)
  const rec = useRef<LiveRecording | null>(null)
  const startedAt = useRef(0)
  const player = useRef<HTMLAudioElement>(null)

  // Another song picked: start over.
  useEffect(() => {
    rec.current?.stop()
    rec.current = null
    setStep('pick')
    setMarks([])
  }, [song.id])

  // Redraw the clock and level meter while recording.
  useEffect(() => {
    if (step !== 'recording') return
    const id = window.setInterval(() => setTick((t) => t + 1), 250)
    return () => window.clearInterval(id)
  }, [step])

  useEffect(() => () => rec.current?.stop(), [])

  // Bring the tap button up to the thumb as soon as tapping starts.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (step === 'recording' || step === 'file') box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [step])
  useEffect(() => () => void (fileUrl && URL.revokeObjectURL(fileUrl)), [fileUrl])

  const now = () => (step === 'recording' ? (performance.now() - startedAt.current) / 1000 : player.current?.currentTime ?? 0)

  const startRecording = async () => {
    unlockAudio()
    setMarks([])
    setStatus('Starting the microphone…')
    try {
      const r = await recordMic(false, 20 * 60)
      rec.current = r
      startedAt.current = r.startedAt
      setStatus('')
      setStep('recording')
    } catch (e) {
      setStatus(`Could not start the microphone: ${(e as Error).message}`)
    }
  }

  const pickFile = (f: File | null) => {
    if (!f) return
    setFile(f)
    setFileUrl(URL.createObjectURL(f))
    setMarks([])
    setStep('file')
  }

  const save = async (raw: Float32Array, name: string) => {
    setStep('saving')
    setStatus('Learning the tune…')
    await new Promise((r) => setTimeout(r, 30))
    const { contour, frames } = contourTimed(raw, SAMPLE_RATE)
    if (contour.length < 50) {
      setStatus('Not enough clear singing in that recording to learn the tune. Try again closer to the singers.')
      setStep('pick')
      return
    }
    setStatus('Making the fingerprint…')
    await new Promise((r) => setTimeout(r, 30))
    const ref: MelodyRef = {
      id: `${song.id}-${Date.now()}`,
      songId: song.id,
      name: label || name,
      contour: Array.from(contour, (v) => Math.round(v * 10) / 10),
      frames: Array.from(frames),
      seconds: raw.length / SAMPLE_RATE,
      added: new Date().toISOString(),
      print: packPrint(fingerprint(raw, SAMPLE_RATE)),
      marks: marks.map((m) => ({ t: Math.round(m.t * 100) / 100, line: m.line })),
    }
    await addRef(ref)
    setStatus(
      marks.length
        ? `Saved, with ${marks.length} line times. Jai can now recognise ${song.title.en} by its tune and follow it line by line.`
        : `Saved. Jai can now recognise ${song.title.en} by its tune. Tap along next time so it can follow line by line too.`,
    )
    setMarks([])
    setLabel('')
    setFile(null)
    setStep('pick')
  }

  const stopRecording = async () => {
    const r = rec.current
    if (!r) return
    const raw = r.rawSamples()
    r.stop()
    rec.current = null
    await save(raw, `Recorded ${new Date().toLocaleDateString()}`)
  }

  const saveFile = async () => {
    if (!file) return
    player.current?.pause()
    setStep('saving')
    setStatus('Reading the recording…')
    try {
      const { raw } = await processFile(file, false, 20 * 60)
      await save(raw, file.name.replace(/\.[^.]+$/, ''))
    } catch (e) {
      setStatus(`Could not read that file: ${(e as Error).message}`)
      setStep('file')
    }
  }

  const mark = (line: number) => setMarks((m) => [...m, { t: now(), line }])
  const last = marks[marks.length - 1]
  const nextLine = last ? Math.min(song.lines.length - 1, last.line + 1) : 0
  const lineText = (i: number) => song.lines[i]?.words.map((w) => w.text.en).join(' ') ?? ''
  const tapping = step === 'recording' || step === 'file'
  const secs = step === 'recording' ? Math.floor(now()) : 0
  const level = rec.current?.level() ?? 0

  return (
    <div className="add-rec" ref={box}>
      {step === 'pick' && (
        <>
          <div className="add-rec-choices">
            <button className="btn primary big" onClick={startRecording}>● Record now</button>
            <label className="btn big file-btn">
              Upload a recording
              <input type="file" accept="audio/*,video/*" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          <label>Label (optional, e.g. "Sunday aarti, Leicester")<input value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        </>
      )}

      {step === 'recording' && (
        <div className="rec-bar">
          <span className="rec-dot" aria-hidden="true" /> Recording {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
          <span className="meter dark" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.round(Math.sqrt(level / 0.15) * 100))}%` }} /></span>
        </div>
      )}
      {step === 'file' && fileUrl && (
        <>
          <p className="fine">Press play, then tap the big button each time a new line starts.</p>
          <audio ref={player} src={fileUrl} controls className="rec-player" />
        </>
      )}

      {tapping && (
        <div className="tap-along">
          <button className="tap-big" onClick={() => mark(nextLine)}>
            <span className="tap-hint">Tap when this line starts</span>
            <span className="tap-line">{lineText(nextLine)}</span>
            <span className="tap-sub">{song.lines[nextLine]?.words.map((w) => w.text.hi).join(' ')}</span>
          </button>
          <div className="tap-row">
            <button className="btn" disabled={!last} onClick={() => last && mark(last.line)}>Same line again</button>
            <button className="btn" disabled={!last} onClick={() => setMarks((m) => m.slice(0, -1))}>Undo</button>
            <span className="fine">{marks.length} tapped</span>
          </div>
          <details className="tap-jump">
            <summary>Singers jumped to another line? Tap it here</summary>
            <ol className="tap-lines">
              {song.lines.map((l) => (
                <li key={l.index}>
                  <button onClick={() => mark(l.index)} className={last?.line === l.index ? 'on' : ''}>
                    {lineText(l.index)}
                  </button>
                </li>
              ))}
            </ol>
          </details>
          <div className="tap-row">
            {step === 'recording' ? (
              <button className="btn primary" onClick={stopRecording}>■ Stop and save</button>
            ) : (
              <>
                <button className="btn primary" onClick={saveFile}>Save</button>
                <button className="btn ghost" onClick={() => { setStep('pick'); setMarks([]) }}>Cancel</button>
              </>
            )}
          </div>
        </div>
      )}

      {status && <p className="fine" role="status">{status}</p>}
    </div>
  )
}
