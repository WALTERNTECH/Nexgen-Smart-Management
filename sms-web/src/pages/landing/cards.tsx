import type { ReactNode } from 'react'
import { BellRing, Check, CloudOff, Droplets, FileText, Plus, Zap } from 'lucide-react'
import { cls } from '../../lib/format'

/** The pictures on the sliding cards. Sample names and figures throughout. */
function Note({ title, text, at, delay = 0 }: { title: string; text: ReactNode; at: string; delay?: number }) {
  return (
    <div className="nt" style={{ animationDelay: `${delay}s` }}>
      <svg viewBox="0 0 64 64" aria-hidden><rect width="64" height="64" rx="16" fill="#111418" /><path d="M22 46V18h21.5v5.6H28.4v6.6h13.4v5.4H28.4V46z" fill="#fff" /><rect x="22" y="49.5" width="21.5" height="3" rx="1.5" fill="#C9A227" /></svg>
      <div><b>{title}<em>{at}</em></b><p>{text}</p></div>
    </div>
  )
}
function Lock({ time, day, children }: { time: string; day: string; children: ReactNode }) {
  return <div className="lk"><i /><span>{day}</span><strong className="num">{time}</strong><div>{children}</div></div>
}
const Head = ({ children, tone }: { children: ReactNode; tone?: string }) => <p className={cls('cd-h', tone)}>{children}</p>

const Alert = () => <div className="cd cd-sky"><Head tone="text-white">Automatic alerts</Head><Lock time="08:00" day="Tuesday 5 January"><Note title="Rent due today" at="now" text="Hi Amina, A1 Amani Towers. KES 45,000. Tap to pay." /></Lock></div>

const Nudges = () => <div className="cd cd-ink"><Head tone="text-white">Before. On the day. After.</Head><div className="mt-auto space-y-1.5">
  <Note title="Due in 3 days" at="2 Jan" text="A4 · KES 45,000" delay={0.1} /><Note title="Due today" at="5 Jan" text="A4 · KES 45,000" delay={0.5} /><Note title="Overdue" at="10 Jan" text="A4 · KES 45,000" delay={0.9} /></div></div>

const Report = () => <div className="cd"><Head>Owner statement</Head><p className="cd-s">Amani Towers · December</p>
  <div className="mt-3 space-y-[7px]">{[['Collected', '6,291,000'], ['Fees', '− 660,551'], ['Repairs', '− 59,500']].map(([a, b]) => <div key={a} className="flex justify-between text-[11.5px] text-ink-600"><span>{a}</span><b className="num font-semibold text-ink-900">{b}</b></div>)}</div>
  <div className="mt-auto rounded-xl bg-ink-900 px-3 py-2.5 text-white"><span className="block text-[10.5px] text-ink-400">Net to the landlord</span><b className="num text-[16px] font-semibold tracking-tight">KES 5,570,949</b></div></div>

const Chart = () => <div className="cd"><Head>Rent collected</Head><p className="cd-s num">KES 28,608,000</p>
  <svg className="-mx-4 -mb-4 mt-auto" viewBox="0 0 214 128" preserveAspectRatio="none" aria-hidden><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#1B93EA" stopOpacity=".5" /><stop offset="1" stopColor="#1B93EA" stopOpacity=".04" /></linearGradient></defs>
    <path d="M0 104 L28 92 L56 96 L84 66 L112 74 L140 42 L172 50 L214 14 V128 H0Z" fill="url(#cg)" /><path className="cd-line" pathLength={1} d="M0 104 L28 92 L56 96 L84 66 L112 74 L140 42 L172 50 L214 14" fill="none" stroke="#1179CE" strokeWidth="2.5" strokeLinejoin="round" /></svg></div>

const Pay = () => <div className="cd cd-gold"><Head>One tap to pay</Head><div className="mt-auto rounded-t-[20px] bg-white px-4 pb-1 pt-4 shadow-[0_-12px_30px_-10px_rgba(60,40,0,.35)] -mb-4"><span className="text-[11px] text-ink-500">A1, Amani Towers</span><b className="num block text-[23px] font-semibold tracking-tight">KES 45,000</b>
  <span className="cd-tap mt-3 grid h-10 place-items-center rounded-xl bg-ink-900 text-[12.5px] font-semibold text-white">Pay with M-Pesa</span><span className="mt-2.5 block pb-3 text-center text-[10.5px] text-ink-500">Paybill also works</span></div></div>

const Words = () => <div className="cd cd-ink justify-center !p-5"><p className="text-[21px] font-medium leading-[1.24] tracking-[-.03em] text-ink-400"><span className="text-white">Every unit</span> <Plus className="inline h-[18px] w-[18px] rounded-full bg-gold-400 p-[3px] text-ink-900" /> every tenant, <span className="text-white">every shilling</span> in one place</p></div>

const Lease = () => <div className="cd"><Head>Lease agreement</Head><p className="cd-s">Amina Otieno · A1</p>
  <div className="mt-3 space-y-1.5">{[100, 92, 97, 60].map((w) => <i key={w} className="block h-[5px] rounded-full bg-ink-100" style={{ width: `${w}%` }} />)}</div>
  <div className="mt-auto rounded-xl border border-dashed border-ink-300 px-2 pt-1"><svg viewBox="0 0 170 56" aria-hidden><path className="cd-line" pathLength={1} d="M14 40 C22 6 38 2 36 24 C34 46 24 46 30 30 C38 12 46 26 48 34 C52 22 58 18 60 34 C64 20 72 18 74 34 C78 22 88 20 88 32 C90 40 100 30 108 30 C118 30 130 30 156 24 M20 48 C60 44 110 44 150 40" fill="none" stroke="#111418" strokeWidth="2.2" strokeLinecap="round" /></svg></div>
  <span className="mt-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-ok-700"><Check className="h-3.5 w-3.5" />Signed on the phone</span></div>

const Bills = () => <div className="cd"><Head>Water &amp; electricity</Head>{([[Droplets, 'Water', '18 units', '2,700', '#1B93EA', 62], [Zap, 'Electricity', '118 kWh', '3,304', '#C9A227', 81]] as const).map(([I, a, b, c, col, w]) => (
  <div key={a} className="mt-3.5"><div className="flex items-center gap-2 text-[11.5px]"><span className="grid h-7 w-7 place-items-center rounded-lg" style={{ background: `${col}22`, color: col }}><I className="h-4 w-4" /></span><span className="leading-tight text-ink-500"><b className="block font-semibold text-ink-900">{a}</b>{b}</span><b className="num ml-auto text-[12.5px] font-semibold">{c}</b></div><i className="mt-2 block h-1.5 overflow-hidden rounded-full bg-ink-100"><i className="cd-bar block h-full rounded-full" style={{ width: `${w}%`, background: col }} /></i></div>))}
  <span className="mt-auto text-[11px] text-ink-500">Added to the rent bill</span></div>

const Rate = () => <div className="cd"><Head>December</Head><div className="relative mx-auto mt-2 w-[124px]"><svg viewBox="0 0 120 120" className="-rotate-90" aria-hidden><circle cx="60" cy="60" r="50" fill="none" stroke="#EFEFEB" strokeWidth="11" /><circle className="cd-ring" cx="60" cy="60" r="50" pathLength={1} fill="none" stroke="#C9A227" strokeWidth="11" strokeLinecap="round" strokeDasharray=".9 1" /></svg><b className="num absolute inset-0 grid place-items-center text-[27px] font-semibold tracking-tight">90%</b></div>
  <div className="mt-auto flex justify-between text-[10.5px] text-ink-500">{[['569', 'paid'], ['55', 'part'], ['49', 'owing']].map(([a, b]) => <span key={b}><b className="num text-[13px] font-semibold text-ink-900">{a}</b> {b}</span>)}</div></div>

const Photo = ({ img, a, b }: { img: string; a: string; b: string }) => <div className="cd !p-0"><img src={`/landing/${img}.webp`} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" draggable={false} /><div className="absolute inset-x-2.5 bottom-2.5 rounded-xl bg-white/95 px-3 py-2"><b className="block text-[12.5px] font-semibold">{a}</b><span className="num text-[11px] text-ink-500">{b}</span></div></div>

const Received = () => <div className="cd !p-0"><img src="/landing/estate-tower.webp" alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" draggable={false} /><div className="absolute inset-x-2 top-2"><Note title="Rent received" at="now" text="A52 · KES 45,000" /></div></div>

const Add = () => <div className="cd cd-glass items-center justify-center text-center"><span className="grid h-11 w-11 place-items-center rounded-full bg-white text-ink-900"><Plus className="h-5 w-5" /></span><p className="mt-4 text-[17px] font-medium leading-tight tracking-tight text-white">Add your first building</p><span className="mt-1.5 text-[11.5px] text-white/80">Free</span></div>

export const CARDS: Array<{ id: string; label: string; el: ReactNode }> = [
  { id: 'alert', label: 'An automatic rent alert on a tenant’s phone', el: <Alert /> },
  { id: 'words', label: 'Every unit, every tenant, every shilling in one place', el: <Words /> },
  { id: 'add', label: 'Add your first building, free', el: <Add /> },
  { id: 'rate', label: '90% of December rent collected', el: <Rate /> },
  { id: 'received', label: 'A rent payment received', el: <Received /> },
  { id: 'bills', label: 'Water and electricity bills', el: <Bills /> },
  { id: 'lease', label: 'A lease signed on a phone', el: <Lease /> },
  { id: 'nudges', label: 'Reminders before, on and after the due day', el: <Nudges /> },
  { id: 'pool', label: 'Amani Towers, 136 of 144 units occupied', el: <Photo img="estate-pool" a="Amani Towers" b="136 of 144 occupied" /> },
  { id: 'pay', label: 'One tap to pay with M-Pesa', el: <Pay /> },
  { id: 'chart', label: 'Rent collected through the year', el: <Chart /> },
  { id: 'report', label: 'An owner statement', el: <Report /> },
]
export const STRIP = [[BellRing, 'Rent reminders'], [Zap, 'Payment links'], [FileText, 'Digital leases'], [Droplets, 'Utility billing'], [Check, 'Owner statements'], [CloudOff, 'Works offline']] as const
