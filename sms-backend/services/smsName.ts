import { AppError } from '@middleware/errorHandler'

/** The longest name put in front of a text: more would push most of them into another paid part. */
export const SMS_NAME_MAX = 25

/** Every agency's texts share one sender, so nobody may pose as Safaricom, a bank or the state. */
const NOT_YOURS = /\b(safaricom|m-?\s?pesa|airtel|telkom|fpesa|kra|ecitizen|police|kcb|(equity|absa|ncba|stanbic|family|i&m|dtb|co-?op(erative)?) bank|kplc|kenya power)\b/i

type Named = { reminder_name?: string | null; business_name?: string | null } | null | undefined

/** Whose name a tenant's text goes out in: the one the agent chose, or the agency's own. */
export function smsNameOf(agent: Named): string {
  if (agent?.reminder_name?.trim()) return agent.reminder_name.trim()
  // Plain characters only: one curly quote would double what every text costs
  const name = (agent?.business_name ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim()
  return NOT_YOURS.test(name) ? '' : name.slice(0, SMS_NAME_MAX).trim()
}

/** Puts the agency's name at the start of a text to a tenant. */
export function inNameOf(agent: Named, message: string): string {
  const name = smsNameOf(agent)
  return !name || message.toLowerCase().startsWith(name.toLowerCase()) ? message : `${name}: ${message}`
}


/** Checks a chosen name. Empty means: use the agency's name. */
export function checkSmsName(value: unknown): string | null {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!name) return null
  if (name.length < 2 || name.length > SMS_NAME_MAX) throw new AppError(`The name on your reminders can have 2 to ${SMS_NAME_MAX} characters`, 400)
  if (!/^[A-Za-z0-9][A-Za-z0-9 &'.-]*$/.test(name) || !/[A-Za-z]/.test(name) || /\.[a-z]{2,}/i.test(name)) throw new AppError("Use letters, numbers, spaces and & ' . - only", 400)
  if (NOT_YOURS.test(name)) throw new AppError('Use your own agency name', 400)
  return name
}
