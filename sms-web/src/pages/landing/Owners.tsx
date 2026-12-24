import { useEffect, useState } from 'react'
import { calm, Count, money, Phone, Pill, src, useSeen } from './parts'

const LAND = [['A52', 'Zawadi Kamau', 45000], ['B5', 'Victor Wekesa', 65000], ['A17', 'Naomi Achieng', 45000], ['B31', 'Peter Maina', 65000], ['A9', 'Grace Njeri', 45000], ['B22', 'Hassan Ali', 65000]] as const
const START = 6291000

/** The landlord's side of the same rent: payments land and the figure moves. */
export function Owners() {
  const [ref, seen] = useSeen<HTMLElement>('-20% 0px')
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!seen || calm()) return
    const t = setInterval(() => setN((k) => (k + 1) % 13), 2400)
    return () => clearInterval(t)
  }, [seen])
  const total = START + Array.from({ length: n }, (_, i) => LAND[i % LAND.length][2]).reduce((a, b) => a + b, 0)
  const feed = Array.from({ length: 3 }, (_, i) => n - 1 - i).map((k) => ({ k, row: LAND[((k % LAND.length) + LAND.length) % LAND.length] }))
  return (
    <section id="owners" ref={ref} className="sec !pt-0" aria-label="For owners">
      <div className="ow">
        <div className="ow-text">
          <h2 className="h2 text-white">Owners watch it land.</h2>
          <p className="mt-5 max-w-[34ch] text-[17px] leading-relaxed text-ink-300">Their buildings. Their rent. The same figures you see, the moment you see them.</p>
          <div className="mt-8"><Pill to="/owner/login">Owner sign in</Pill></div>
        </div>
        <div className="ow-stage">
          <Phone className="ow-phone"><img src={src('owner-m', 390)} srcSet={`${src('owner-m', 390)} 390w, ${src('owner-m', 780)} 780w`} sizes="280px" width={390} height={844} alt="The owner portal on a phone" loading="lazy" draggable={false} /></Phone>
          <div className="ow-live" aria-hidden>
            <p><span><i />Live</span>Amani Towers</p>
            <b><Count to={total} ms={900} /></b>
            <ul>{feed.map(({ k, row: [u, who, a] }) => <li key={k}><em>{u}</em><span>{who}</span><strong>+{money(a).slice(4)}</strong></li>)}</ul>
          </div>
        </div>
      </div>
    </section>
  )
}
