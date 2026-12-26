import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cls } from '../../lib/format'

export const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`
export const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

export const Arrow = () => <svg className="ar" viewBox="0 0 20 20" aria-hidden><path d="M3.500 10h12M11 5l5 5-5 5" /></svg>

/** The buttons of the site: solid gold, solid black, or an outline. */
export function Go({ to, href, children, tone = 'gold', small, className }: { to?: string; href?: string; children: string; tone?: 'gold' | 'ink' | 'line'; small?: boolean; className?: string }) {
  const c = cls('go', `go-${tone}`, small && 'go-small', className)
  const inside = <><span>{children}</span>{tone !== 'line' && <Arrow />}</>
  return to ? <Link className={c} to={to}>{inside}</Link> : <a className={c} href={href}>{inside}</a>
}

export const src = (name: string, w: number) => `/landing/${name}-${w}.webp`

export function Phone({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cls('ph', className)}><div className="ph-in">{children}</div></div>
}

/** True while the element is on screen: nothing animates out of sight. */
export function useSeen<T extends HTMLElement>(margin = '0px') {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') { setSeen(true); return }
    const io = new IntersectionObserver(([e]) => setSeen(e.isIntersecting), { rootMargin: margin })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [margin])
  return [ref, seen] as const
}

/** Runs a number from where it is to its new value. */
export function Count({ to, ms = 700, format = money, from: start = to }: { to: number; ms?: number; format?: (n: number) => string; from?: number }) {
  const [n, setN] = useState(start)
  const from = useRef(start)
  useEffect(() => {
    if (calm() || from.current === to) { from.current = to; setN(to); return }
    const a = from.current, t0 = performance.now()
    let id = 0
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms), v = a + (to - a) * (1 - Math.pow(1 - p, 3))
      from.current = v; setN(v)
      if (p < 1) id = requestAnimationFrame(step); else from.current = to
    }
    id = requestAnimationFrame(step)
    return () => cancelAnimationFrame(id)
  }, [to, ms])
  return <span className="num">{format(n)}</span>
}
