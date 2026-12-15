import { cls } from '../lib/format'

export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cls('shrink-0', className)} aria-hidden>
      <rect width="64" height="64" rx="14" fill="#111418" />
      <path d="M22 46V18h21.5v5.6H28.4v6.6h13.4v5.4H28.4V46z" fill="#fff" />
      <rect x="22" y="49.5" width="21.5" height="3" rx="1.5" fill="#C9A227" />
    </svg>
  )
}

export function Brand({ dark, compact }: { dark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <Mark className={cls('h-9 w-9', dark && 'ring-1 ring-white/10 rounded-[10px]')} />
      {!compact && (
        <div className="leading-tight">
          <div className={cls('text-[15px] font-extrabold tracking-[0.08em]', dark ? 'text-white' : 'text-ink-900')}>FPESA <span className={dark ? 'text-gold-400' : 'text-gold-600'}>MARKETSYNC</span></div>
          <div className={cls('text-[11px] font-medium tracking-wide', dark ? 'text-ink-400' : 'text-ink-500')}>Property Management Solutions</div>
        </div>
      )}
    </div>
  )
}
