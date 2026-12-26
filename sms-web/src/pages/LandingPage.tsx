import { useEffect } from 'react'
import './landing.css'
import { Hero, Top } from './landing/Hero'
import { Match } from './landing/Match'
import { Nudges } from './landing/Nudges'
import { Owners } from './landing/Owners'
import { Go } from './landing/parts'
import { Showcase } from './landing/Showcase'
import { Slides } from './landing/Slides'
import { TryIt } from './landing/TryIt'
import { SiteFooter } from './LegalPages'

export function LandingPage() {
  useEffect(() => {
    document.documentElement.classList.add('ld-page')
    return () => document.documentElement.classList.remove('ld-page')
  }, [])
  return (
    <div className="ld">
      <Top />
      <main><Hero /><Match /><Slides /><Nudges /><Showcase /><TryIt /><Owners />
        <section className="fin" aria-label="Create an account">
          <div className="wrap"><h2 className="h2">Built for agencies.</h2><div><Go to="/register">Create account</Go><Go tone="line" to="/login">Sign in</Go></div></div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
