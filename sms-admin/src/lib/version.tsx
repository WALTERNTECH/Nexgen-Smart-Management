import toast from 'react-hot-toast'

/**
 * Notices when a new version has been deployed and loads it, so nobody keeps
 * working in an old copy of the app (an open tab or an installed app can run
 * for days). Checks when the app comes back into view and every 5 minutes.
 */
const BUNDLE = /\/assets\/index-[^"'\s]+\.js/

function runningBundle(): string | null {
  for (const s of Array.from(document.scripts)) {
    const m = s.src.match(BUNDLE)
    if (m) return m[0]
  }
  return null
}

async function deployedBundle(): Promise<string | null> {
  try {
    const res = await fetch(`/?v=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    return (await res.text()).match(BUNDLE)?.[0] ?? null
  } catch {
    return null // offline: keep going with what is here
  }
}

export function watchForUpdates() {
  if (!import.meta.env.PROD) return
  const mine = runningBundle()
  if (!mine) return
  let shown = false
  const reload = () => location.reload()
  const check = async (returning: boolean) => {
    const latest = await deployedBundle()
    if (!latest || latest === mine) return
    // Coming back to the app, or not signed in yet: nothing is lost by loading it now
    if (returning || location.pathname.startsWith('/login')) return reload()
    if (shown) return
    shown = true
    toast((t) => (
      <span className="flex items-center gap-3">
        <span>A new version of FPESA MarketSync is ready.</span>
        <button className="rounded-lg bg-white px-2.5 py-1 text-[14px] font-semibold text-ink-900" onClick={() => { toast.dismiss(t.id); reload() }}>Reload</button>
      </span>
    ), { duration: Infinity, id: 'new-version' })
  }
  void check(true)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void check(true) })
  setInterval(() => { if (document.visibilityState === 'visible') void check(false) }, 5 * 60_000)
}
