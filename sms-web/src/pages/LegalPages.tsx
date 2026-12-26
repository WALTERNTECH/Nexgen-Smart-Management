import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import './landing.css'
import { Brand } from '../components/Brand'

const SUPPORT = 'support@fpesa.markets'
const Mail = () => <a className="font-semibold text-ink-900 underline decoration-gold-300 decoration-2 underline-offset-4" href={`mailto:${SUPPORT}`}>{SUPPORT}</a>

export function SiteFooter() {
  const link = 'block py-1 text-[16px] font-medium text-white hover:underline underline-offset-4'
  const head = 'mb-1.5 text-[14.5px] font-semibold text-ink-400'
  return (
    <footer className="border-t border-ink-700 bg-ink-950 text-white">
      <div className="mx-auto grid max-w-[1280px] grid-cols-2 gap-x-6 gap-y-9 px-5 py-12 sm:px-8 md:grid-cols-[1.6fr_1fr_1fr_1.4fr] lg:px-12">
        <div className="col-span-2 md:col-span-1"><Link to="/" aria-label="FPESA MarketSync home" className="inline-block"><Brand dark /></Link><p className="mt-5 text-[14px] text-ink-400">© {new Date().getFullYear()} FPESA MarketSync Solutions</p></div>
        <nav aria-label="Agents"><p className={head}>Agents</p><Link className={link} to="/login">Sign in</Link><Link className={link} to="/register">Create account</Link></nav>
        <nav aria-label="Owners"><p className={head}>Owners</p><Link className={link} to="/owner/login">Owner sign in</Link></nav>
        <nav aria-label="Help and legal" className="col-span-2 md:col-span-1"><p className={head}>Help</p><a className={link} href={`mailto:${SUPPORT}`}>{SUPPORT}</a><Link className={link} to="/privacy">Privacy</Link><Link className={link} to="/terms">Terms</Link></nav>
      </div>
    </footer>
  )
}

function Doc({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => { window.scrollTo(0, 0) }, [title])
  return (
    <div className="ld flex min-h-dvh flex-col bg-paper text-ink-900">
      <header className="bg-ink-950"><div className="mx-auto flex max-w-[1240px] items-center justify-between px-5 py-6 sm:px-8"><Link to="/" aria-label="FPESA MarketSync home"><Brand dark /></Link><Link to="/login" className="text-[15px] font-semibold text-white hover:text-gold-400">Sign in</Link></div></header>
      <main className="mx-auto w-full max-w-[720px] flex-1 px-5 py-16 sm:px-8 sm:py-24">
        <h1 className="ld-h text-[clamp(42px,7vw,68px)]">{title}</h1>
        <p className="mt-4 text-[14px] text-ink-500">Last updated 24 December 2026</p>
        <div className="mt-10 space-y-9">{children}</div>
      </main>
      <SiteFooter />
    </div>
  )
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section><h2 className="text-[20px] font-semibold tracking-tight">{title}</h2><div className="mt-2.5 space-y-3 text-[16px] leading-relaxed text-ink-600">{children}</div></section>
)

export function PrivacyPage() {
  return (
    <Doc title="Privacy">
      <Part title="What we keep">
        <p><b className="text-ink-900">Agents.</b> Name, business, email, phone, office location, national ID number, KRA PIN if you give one, and where your payouts go.</p>
        <p><b className="text-ink-900">Tenants and landlords.</b> The details their agent enters: names, phone numbers, email, tenant ID numbers, unit, lease, rent, deposit, and payments. A tenant who signs a lease online also leaves a signature.</p>
        <p><b className="text-ink-900">Payments.</b> What Safaricom sends with each payment: amount, time, receipt number, account number, and the payer’s name and number, which may be masked.</p>
        <p><b className="text-ink-900">Payment links.</b> A rent reminder can carry a private link. Anyone holding it can see the tenant’s first name, unit and balance, and pay. It never shows the full phone number or any ID.</p>
      </Part>
      <Part title="What it is for">
        <p>Matching rent to the right unit, paying agents, sending reminders, leases and statements, keeping accounts secure, and meeting legal duties. Nothing else.</p>
      </Part>
      <Part title="Who sees it">
        <p>Your agent sees the records for their own properties. A landlord sees the statement for their own property. We see records when running or supporting the service.</p>
        <p>We use Safaricom to move money, Africa’s Talking to send SMS, an email provider, and hosting companies that store the data. The data is stored in Frankfurt, Germany. We do not sell personal data.</p>
      </Part>
      <Part title="How long">
        <p>For as long as the agent’s account is open, and after that only for as long as payment and tax records must be kept.</p>
      </Part>
      <Part title="Your rights">
        <p>Under Kenya’s Data Protection Act you can ask to see, correct or delete your data, or object to how it is used. Tenants can ask their agent, or write to us at <Mail />. You can also complain to the Office of the Data Protection Commissioner.</p>
      </Part>
      <Part title="On your device">
        <p>The app saves your records in your browser so it works without internet. Signing out clears them, except payments you recorded offline that have not been sent yet. There are no advertising trackers.</p>
      </Part>
    </Doc>
  )
}

export function TermsPage() {
  return (
    <Doc title="Terms">
      <Part title="The service">
        <p>FPESA MarketSync helps property agents manage units, tenants, rent, bills, leases and landlord statements. By creating an account you accept these terms.</p>
      </Part>
      <Part title="Your account">
        <p>Give correct details and keep your password and sign-in codes to yourself. You are responsible for what is done from your account. Tell us at once if someone else has used it.</p>
      </Part>
      <Part title="Rent through the paybill">
        <p>Rent paid to our paybill with a unit’s account number is recorded for that unit and paid out to the account you chose, less our fee and Safaricom’s transfer charge. Payouts are normally sent once a day. They can be late if Safaricom or a bank is delayed, or if we need to check a payment.</p>
        <p>Make sure tenants use the right account number, and that your payout details are correct. We cannot always recover money sent to details you entered wrongly.</p>
      </Part>
      <Part title="Price">
        <p>0.5% of rent paid through the paybill. The rest of the service is free. If the price changes, we will tell you before it applies.</p>
      </Part>
      <Part title="Your tenants and landlords">
        <p>You must have the right to manage the properties you add, and to give us your tenants’ and landlords’ details. You remain responsible for your agreements with them, and for the leases you send.</p>
      </Part>
      <Part title="Fair use">
        <p>Do not use the service for fraud, to send messages people have not agreed to, or to try to reach other people’s records. We may suspend an account that does.</p>
      </Part>
      <Part title="Ending">
        <p>You can stop at any time. Money already collected for you is still paid out. You can export your records before you leave.</p>
      </Part>
      <Part title="Law and contact">
        <p>The laws of Kenya apply. Questions: <Mail />.</p>
      </Part>
    </Doc>
  )
}
