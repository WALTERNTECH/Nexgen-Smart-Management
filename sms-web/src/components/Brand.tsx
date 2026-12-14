import { cls } from '../lib/format'

export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cls('shrink-0', className)} aria-hidden>
      <rect width="64" height="64" rx="14" fill="#111418" />
      <path d="M19 46V18h5.2l14.6 19.3V18H45v28h-5.1L25.2 26.7V46z" fill="#fff" />
      <rect x="19" y="49.5" width="26" height="3" rx="1.5" fill="#C9A227" />
    </svg>
  )
}

export function Brand({ dark, compact }: { dark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <Mark className={cls('h-9 w-9', dark && 'ring-1 ring-white/10 rounded-[10px]')} />
      {!compact && (
        <div className="leading-tight">
          <div className={cls('text-[15px] font-extrabold tracking-[0.08em]', dark ? 'text-white' : 'text-ink-900')}>NEXGEN</div>
          <div className={cls('text-[11px] font-medium tracking-wide', dark ? 'text-ink-400' : 'text-ink-500')}>Smart Management System</div>
        </div>
      )}
    </div>
  )
}
