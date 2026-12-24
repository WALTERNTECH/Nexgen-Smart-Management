import type { CSSProperties } from 'react'

/** The living sky: real layers instead of a film, so it stays sharp on any screen. */
const set = (n: string, a: number, b: number) => ({ src: `/landing/${n}-${a}.webp`, srcSet: `/landing/${n}-${a}.webp ${a}w, /landing/${n}-${b}.webp ${b}w` })
export function Sky({ playing = true, first }: { playing?: boolean; first?: boolean }) {
  const load = first ? { fetchPriority: 'high' as const } : { loading: 'lazy' as const }
  return (
    <div className="sk" data-still={!playing} aria-hidden style={{ '--px': 0 } as CSSProperties}>
      <i className="sk-sun" />
      {[1, 2, 3].map((n) => <img key={n} className={`sk-puff sk-p${n}`} src={`/landing/puff-${n}.webp`} alt="" loading={first ? undefined : 'lazy'} draggable={false} />)}
      <span className="sk-side sk-l"><img {...set('tower-a', 520, 930)} sizes="(max-width: 700px) 70vw, 32vw" alt="" {...load} draggable={false} /></span>
      <span className="sk-side sk-r"><img {...set('tower-b', 520, 930)} sizes="(max-width: 700px) 70vw, 33vw" alt="" {...load} draggable={false} /></span>
      <img className="sk-bank" {...set('bank', 1440, 2880)} sizes="118vw" alt="" loading={first ? undefined : 'lazy'} draggable={false} />
    </div>
  )
}
