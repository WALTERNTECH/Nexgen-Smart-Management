import { useEffect } from 'react'
import './landing.css'
import { Hero } from './landing/Hero'
import { Match, Ticker } from './landing/Match'
import { Nudges } from './landing/Nudges'
import { Owners } from './landing/Owners'
import { calm, Go } from './landing/parts'
import { Showcase } from './landing/Showcase'
import { Slides } from './landing/Slides'
import { Top } from './landing/Top'
import { TryIt } from './landing/TryIt'
import { Windows } from './landing/Windows'
import { SiteFooter } from './LegalPages'

export function LandingPage() {
  useEffect(() => {
    document.documentElement.classList.add('ld-page')
    const parts = calm() ? [] : Array.from(document.querySelectorAll<HTMLElement>('.ld main > section:not(.hr) > .wrap > *'))
    const io = new IntersectionObserver((all) => all.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('rv-in'); io.unobserve(e.target) } }), { rootMargin: '0px 0px -8% 0px' })
    parts.forEach((p) => { if (p.getBoundingClientRect().top > window.innerHeight) { p.classList.add('rv'); io.observe(p) } })
    return () => { io.disconnect(); document.documentElement.classList.remove('ld-page') }
  }, [])
  return (
    <div className="ld">
      <Top />
      <main><Hero /><Ticker /><Match /><Showcase /><Slides /><Nudges /><TryIt /><Owners />
        <section className="fin" aria-label="Create an account">
          <Windows tone="night" />
          <div className="wrap"><h2 className="h2">Built for agencies.</h2><div><Go to="/register">Create account</Go><Go tone="line" to="/login">Sign in</Go></div></div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
