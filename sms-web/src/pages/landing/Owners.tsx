import { useEffect, useState } from 'react'
import { calm, Count, Go, money, Phone, src, useSeen } from './parts'
import { Windows } from './Windows'

const LAND = [['A52', 'Zawadi Kamau', 45000], ['B5', 'Victor Wekesa', 65000], ['A17', 'Naomi Achieng', 45000], ['B31', 'Peter Maina', 65000], ['A9', 'Grace Njeri', 45000], ['B22', 'Hassan Ali', 65000]] as const
const START = 6630500

/** The owners' way in: their own portal, and what it shows. */
export function Owners() {
  const [ref, seen] = useSeen<HTMLElement>('-20% 0px')
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!seen || calm()) return
    const t = setInterval(() => setN((k) => (k + 1) % 13), 2600)
    return () => clearInterval(t)
  }, [seen])
  const total = START + Array.from({ length: n }, (_, i) => LAND[i % LAND.length][2]).reduce((a, b) => a + b, 0)
  const feed = Array.from({ length: 3 }, (_, i) => n - 1 - i).map((k) => ({ k, row: LAND[((k % LAND.length) + LAND.length) % LAND.length] }))
  return (
    <section id="owners" ref={ref} className="ow" aria-label="Owners">
      <Windows tone="gold" />
      <div className="wrap">
        <div className="ow-text">
          <h2 className="h2">Owners.</h2>
          <ul><li>See every payment as it lands</li><li>See which units are paid, owing or empty</li><li>Download each month’s statement</li></ul>
          <Go tone="ink" to="/owner/login">Owner sign in</Go>
          <p>First time? Ask your agent for your link.</p>
        </div>
        <div className="ow-stage">
          <Phone className="ow-phone"><img src={src('owner-m', 390)} srcSet={`${src('owner-m', 390)} 390w, ${src('owner-m', 780)} 780w`} sizes="280px" width={390} height={844} alt="The owner portal on a phone" loading="lazy" draggable={false} /></Phone>
          <div className="ow-live" aria-hidden>
            <p>Amani Towers<span>Live</span></p>
            <b><Count to={total} ms={900} /></b>
            <ul>{feed.map(({ k, row: [u, who, a] }) => <li key={k}><em>{u}</em><span>{who}</span><strong className="num">+{money(a).slice(4)}</strong></li>)}</ul>
          </div>
        </div>
      </div>
    </section>
  )
}
