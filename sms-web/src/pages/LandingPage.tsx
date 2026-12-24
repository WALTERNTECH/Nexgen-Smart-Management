import { useEffect } from 'react'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource/geist-mono/latin-500.css'
import './landing.css'
import { Hero } from './landing/Hero'
import { Nudges } from './landing/Nudges'
import { Owners } from './landing/Owners'
import { Pill } from './landing/parts'
import { Showcase } from './landing/Showcase'
import { Sky } from './landing/Sky'
import { TryIt } from './landing/TryIt'
import { SiteFooter } from './LegalPages'

export function LandingPage() {
  useEffect(() => {
    document.body.style.background = '#fff'
    document.documentElement.classList.add('ld-smooth')
    return () => { document.body.style.background = ''; document.documentElement.classList.remove('ld-smooth') }
  }, [])
  return (
    <div className="ld">
      <main><Hero /><Nudges /><Showcase /><TryIt /><Owners />
        <section className="fin" aria-label="Get started">
          <Sky />
          <div><h2>Start with one building.</h2><div className="mt-8 flex justify-center"><Pill to="/register">Get started</Pill></div></div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
