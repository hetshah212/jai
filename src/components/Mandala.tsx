// The marigold ring around the Listen button: 24 petals that fill in as Jai listens
// (seconds used in tap mode, time held in hold mode) and turn gently while it listens.
import type { ReactNode } from 'react'

const OUTER = 24
const INNER = 12

export default function Mandala({ progress, state, children }: { progress: number; state: 'idle' | 'listening' | 'success'; children: ReactNode }) {
  const lit = Math.round(Math.max(0, Math.min(1, progress)) * OUTER)
  return (
    <div className={`mandala ${state}`}>
      <svg viewBox="-100 -100 200 200" aria-hidden="true">
        <g className="ring outer">
          {Array.from({ length: OUTER }, (_, i) => (
            <ellipse
              key={i}
              className={state === 'success' || i < lit ? 'petal on' : 'petal'}
              cx="0"
              cy="-86"
              rx="7.5"
              ry="13"
              transform={`rotate(${(i * 360) / OUTER})`}
            />
          ))}
        </g>
        <g className="ring inner">
          {Array.from({ length: INNER }, (_, i) => (
            <path key={i} className="leaf" d="M0 -64 C 9 -72 9 -84 0 -92 C -9 -84 -9 -72 0 -64 Z" transform={`rotate(${(i * 360) / INNER + 15}) scale(.86)`} />
          ))}
        </g>
        <circle className="halo" r="64" />
      </svg>
      <div className="mandala-core">{children}</div>
    </div>
  )
}
