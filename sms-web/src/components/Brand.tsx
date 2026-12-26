import { cls } from '../lib/format'

export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cls('shrink-0', className)} aria-hidden>
      <rect width="64" height="64" rx="8" fill="#111418" />
      <path d="M22 46V18h21.5v5.6H28.4v6.6h13.4v5.4H28.4V46z" fill="#fff" />
      <rect x="22" y="49.5" width="21.5" height="3" rx="1.5" fill="#C9A227" />
    </svg>
  )
}

export function Brand({ dark, compact }: { dark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <Mark className={cls('h-9 w-9', dark && 'border border-ink-600 rounded-[5px]')} />
      {!compact && (
        <div className="leading-tight">
          <div className={cls('text-[17px] font-extrabold tracking-[-.015em]', dark ? 'text-white' : 'text-ink-900')}>FPESA <span className={dark ? 'text-gold-300' : undefined}>MarketSync</span></div>
          <div className={cls('whitespace-nowrap text-[12px] font-medium', dark ? 'text-ink-300' : 'text-ink-600')}>Property Management Solutions</div>
        </div>
      )}
    </div>
  )
}
