import { forwardRef, useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react'
import { cls, monthLabel, shiftMonth, thisMonth } from '../lib/format'

// ── Buttons ────────────────────────────────────────────────────────────────

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'gold'
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant; size?: 'md' | 'sm'; loading?: boolean; icon?: ReactNode; block?: boolean
}
// Written out in full so Tailwind keeps every variant in the build
const VARIANT: Record<Variant, string> = { primary: 'btn-primary', gold: 'btn-gold', secondary: 'btn-secondary', ghost: 'btn-ghost', danger: 'btn-danger' }
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon, block, className, children, disabled, type = 'button', ...rest }, ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cls('btn', VARIANT[variant], size === 'sm' && 'btn-sm', block && 'w-full', className)}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  )
})

// ── Form fields ────────────────────────────────────────────────────────────

export function Field({ label, hint, error, children, className, optional }: {
  label?: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string; optional?: boolean
}) {
  return (
    <div className={className}>
      {label && (
        <span className="label">
          {label}
          {optional && <span className="ml-1 font-normal text-ink-500">(optional)</span>}
        </span>
      )}
      {children}
      {error ? <p className="mt-1.5 text-[14px] text-bad-600">{error}</p> : hint ? <p className="mt-1.5 text-[13.5px] text-ink-500">{hint}</p> : null}
    </div>
  )
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ className, invalid, ...rest }, ref) {
    return <input ref={ref} className={cls('input', invalid && 'input-invalid', className)} {...rest} />
  },
)

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }>(
  function Select({ className, invalid, children, ...rest }, ref) {
    return (
      <select ref={ref} className={cls('input appearance-none bg-[length:16px] bg-[right_12px_center] bg-no-repeat pr-9', invalid && 'input-invalid', className)}
        style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7280' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}
        {...rest}>
        {children}
      </select>
    )
  },
)

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cls('input min-h-[96px] resize-y', className)} {...rest} />
  },
)

/** Kenyan mobile number: fixed +254 prefix and exactly 9 digits (7XXXXXXXX or 1XXXXXXXX). */
export function phoneError(digits: string): string | null {
  if (!digits) return 'Enter the phone number'
  if (!/^[71]/.test(digits)) return 'Number should start with 7 or 1'
  if (digits.length !== 9) return `Enter all 9 digits (${digits.length}/9)`
  return null
}

export function PhoneInput({ value, onChange, invalid, id, autoFocus, disabled }: {
  value: string; onChange: (digits: string) => void; invalid?: boolean; id?: string; autoFocus?: boolean; disabled?: boolean
}) {
  const shown = value.replace(/(\d{3})(\d{0,3})(\d{0,3})/, (_m, a, b, c) => [a, b, c].filter(Boolean).join(' '))
  return (
    <div className={cls('field flex h-11 overflow-hidden rounded-lg border bg-white transition focus-within:ring-1',
      invalid ? 'border-bad-600 focus-within:ring-bad-600' : 'border-ink-300 focus-within:border-ink-900 focus-within:ring-ink-900',
      disabled && 'bg-ink-50')}>
      <span className="flex select-none items-center border-r border-ink-200 bg-ink-50 px-3.5 text-[15px] font-semibold text-ink-800">+254</span>
      <input
        id={id}
        autoFocus={autoFocus}
        disabled={disabled}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        className="num min-w-0 flex-1 bg-transparent px-3 text-[15px] outline-none"
        value={shown}
        onChange={(e) => {
          let d = e.target.value.replace(/\D/g, '')
          if (d.startsWith('254')) d = d.slice(3)
          if (d.startsWith('0')) d = d.slice(1)
          onChange(d.slice(0, 9))
        }}
        aria-invalid={invalid}
      />
    </div>
  )
}

export function MoneyInput({ value, onChange, invalid, placeholder, autoFocus }: {
  value: string; onChange: (v: string) => void; invalid?: boolean; placeholder?: string; autoFocus?: boolean
}) {
  return (
    <div className={cls('field flex h-11 overflow-hidden rounded-lg border bg-white transition focus-within:ring-1',
      invalid ? 'border-bad-600 focus-within:ring-bad-600' : 'border-ink-300 focus-within:border-ink-900 focus-within:ring-ink-900')}>
      <span className="flex items-center border-r border-ink-200 bg-ink-50 px-3 text-[14px] font-semibold text-ink-600">KES</span>
      <input
        inputMode="numeric"
        autoFocus={autoFocus}
        placeholder={placeholder}
        className="num min-w-0 flex-1 bg-transparent px-3 text-[15px] outline-none"
        value={value ? Number(value).toLocaleString('en-KE') : ''}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 9))}
      />
    </div>
  )
}

export function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[15px] text-ink-700">
      <input type="checkbox" className="mt-0.5 h-[18px] w-[18px] rounded border-ink-300 accent-ink-900" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

// ── Layout pieces ──────────────────────────────────────────────────────────

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[28px] font-extrabold tracking-[-.025em] text-ink-900 sm:text-[34px]">{title}</h1>
        {subtitle && <p className="mt-1 text-[15.5px] text-ink-600">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function Card({ children, className, title, action, pad = true }: {
  children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode; pad?: boolean
}) {
  return (
    <section className={cls('card', className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-ink-200 px-4 py-3.5 sm:px-5">
          <h2 className="text-[18px] font-extrabold tracking-[-.015em] text-ink-900">{title}</h2>
          {action}
        </header>
      )}
      <div className={pad ? 'p-4 sm:p-5' : ''}>{children}</div>
    </section>
  )
}

export function Stat({ label, value, hint, tone = 'ink' }: {
  label: string; value: ReactNode; hint?: ReactNode; tone?: 'ink' | 'ok' | 'bad' | 'gold' | 'warn'
}) {
  const tones = { ink: 'text-ink-900', ok: 'text-ok-700', bad: 'text-bad-700', gold: 'text-gold-700', warn: 'text-warn-700' }
  return (
    <div className="card p-4 sm:p-5">
      <div className="text-[14.5px] font-semibold text-ink-600">{label}</div>
      <div className={cls('num mt-1.5 whitespace-nowrap text-[17.5px] font-extrabold tracking-[-.03em] xs:text-[20px] sm:text-[27px]', tones[tone])}>{value}</div>
      {hint && <div className="mt-1 text-[13.5px] text-ink-500">{hint}</div>}
    </div>
  )
}

const BADGES: Record<string, [string, string]> = {
  paid: ['bg-ok-700 text-white', 'Paid'],
  partial: ['bg-gold-300 text-ink-950', 'Part paid'],
  unpaid: ['bg-bad-600 text-white', 'Owing'],
  vacant: ['bg-ink-200 text-ink-800', 'Vacant'],
  sent: ['bg-ok-700 text-white', 'Paid out'],
  pending: ['bg-ink-200 text-ink-900', 'Payout queued'],
  queued: ['bg-ink-200 text-ink-900', 'In the next settlement'],
  batched: ['bg-gold-300 text-ink-950', 'Paying out (settlement)'],
  processing: ['bg-gold-300 text-ink-950', 'Paying out'],
  unconfirmed: ['bg-gold-300 text-ink-950', 'Being checked'],
  failed: ['bg-bad-600 text-white', 'Payout failed'],
  held: ['bg-gold-300 text-ink-950', 'Payout on hold'],
  none: ['bg-ink-200 text-ink-800', 'Recorded'],
  delivered: ['bg-ok-700 text-white', 'Sent'],
  active: ['bg-ok-700 text-white', 'Active'],
  former: ['bg-ink-200 text-ink-800', 'Moved out'],
}
export function Badge({ status, children }: { status: string; children?: ReactNode }) {
  const [style, text] = BADGES[status] ?? ['bg-ink-200 text-ink-900', status]
  return <span className={cls('chip', style)}>{children ?? text}</span>
}

export function Empty({ title, text, action }: { title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <p className="text-[17px] font-bold text-ink-900">{title}</p>
      {text && <p className="mt-1 max-w-sm text-[15px] text-ink-500">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cls('h-5 w-5 animate-spin text-ink-500', className)} />
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="flex items-center justify-center gap-2 py-16 text-[15px] text-ink-500"><Spinner />{label}</div>
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card flex flex-col items-center gap-3 px-6 py-10 text-center">
      <p className="text-[15px] text-ink-700">{message}</p>
      {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  )
}

export function MonthPicker({ value, onChange, max = thisMonth() }: { value: string; onChange: (v: string) => void; max?: string }) {
  return (
    <div className="inline-flex h-11 items-center justify-between rounded-lg border border-ink-300 bg-white">
      <button className="flex h-full w-12 items-center justify-center text-ink-900 hover:text-ink-900" onClick={() => onChange(shiftMonth(value, -1))} aria-label="Previous month">
        <ChevronLeft className="h-4 w-4" />
      </button>
      <span className="min-w-[124px] text-center text-[15px] font-semibold text-ink-900">{monthLabel(value)}</span>
      <button className="flex h-full w-12 items-center justify-center text-ink-900 hover:text-ink-900 disabled:opacity-30" disabled={value >= max} onClick={() => onChange(shiftMonth(value, 1))} aria-label="Next month">
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, items, className }: { className?: string; value: T; onChange: (v: T) => void; items: Array<{ value: T; label: ReactNode }> }) {
  return (
    <div className={cls('inline-flex max-w-full gap-1 overflow-x-auto rounded-lg border border-ink-200 bg-white p-1', className)}>
      {items.map((it) => (
        <button key={it.value} onClick={() => onChange(it.value)}
          className={cls('h-9 whitespace-nowrap rounded-md px-3.5 text-[14.5px] font-semibold transition',
            value === it.value ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900')}>
          {it.label}
        </button>
      ))}
    </div>
  )
}

// ── Modal: centered on desktop, bottom sheet on phones ───────────────────

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }: {
  open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'md' | 'lg' | 'xl'
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [open, onClose])
  if (!open) return null
  const widths = { md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' }
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="absolute inset-0 bg-ink-950/70" onClick={onClose} />
      <div ref={panel} className={cls('relative flex max-h-[92dvh] w-full flex-col rounded-t-xl bg-white shadow-pop sm:max-h-[88vh] sm:rounded-xl', widths[size])}>
        <div className="mx-auto mt-2.5 h-1 w-10 bg-ink-200 sm:hidden" />
        <header className="flex items-start justify-between gap-4 px-5 pb-3 pt-4 sm:px-6 sm:pt-5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[21px] font-extrabold tracking-[-.02em] text-ink-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[14.5px] text-ink-500">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="-mr-1.5 rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 hover:text-ink-900" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 sm:px-6">{children}</div>
        {footer && <footer className="pb-safe flex flex-col-reverse gap-2 border-t border-ink-200 px-5 py-3.5 sm:flex-row sm:justify-end sm:px-6">{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}

export function Confirm({ open, onClose, onConfirm, title, text, confirmLabel = 'Confirm', danger, loading }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; text: ReactNode; confirmLabel?: string; danger?: boolean; loading?: boolean
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
      </>}>
      <div className="text-[15px] leading-relaxed text-ink-700">{text}</div>
    </Modal>
  )
}

/** A search box with an icon. */
export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <svg className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input className="input pl-10" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} type="search" />
    </div>
  )
}
