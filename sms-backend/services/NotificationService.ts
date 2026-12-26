import axios from 'axios'
import { logger } from '@config/logger'
import { env } from '@config/env'
import { AppError } from '@middleware/errorHandler'
import { readSetting, writeSetting } from './settingsStore'
import { seal, open } from './secretBox'

/**
 * The Africa's Talking account used for SMS. Set in the admin console; until
 * then the AT_* environment settings are used.
 */
interface SmsStored { username?: string; apiKey?: string /* sealed */; senderId?: string; updatedAt?: string }
export interface SmsConfig { username: string; apiKey: string; senderId: string; source: 'console' | 'environment' }

export async function smsConfig(): Promise<SmsConfig> {
  const s = await readSetting<SmsStored>('sms')
  if (s.username && s.apiKey) return { username: s.username, apiKey: open(s.apiKey), senderId: s.senderId ?? '', source: 'console' }
  return { username: env.africastalking.username, apiKey: env.africastalking.apiKey, senderId: env.africastalking.senderId, source: 'environment' }
}

const hostOf = (username: string) => (username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com')

/**
 * The SMS account itself is the problem (key refused, no credit, not set up):
 * no text can go out until the administrator fixes it, so senders stop and the
 * message is tried again later instead of failing for one person after another.
 */
export class SmsAccountError extends AppError {
  constructor(public reason: string) {
    super('SMS is not working right now, so nothing was sent. The FPESA MarketSync team has to fix it. Please try again later.', 503, 'SMS_ACCOUNT')
  }
}

export interface SmsHealth { state: 'ok' | 'refused' | 'no_credit' | 'unreachable' | 'off'; balance: string | null; reason: string | null }

/** Asks Africa's Talking whether the account in use works, and its credit. Sends nothing. */
export async function smsHealth(): Promise<SmsHealth> {
  const c = await smsConfig()
  if (!c.apiKey) return { state: 'off', balance: null, reason: 'No API key is saved' }
  try {
    const { data } = await axios.get(`${hostOf(c.username)}/version1/user`, { params: { username: c.username }, headers: { apiKey: c.apiKey, Accept: 'application/json' }, timeout: 8_000 })
    const balance = typeof data?.UserData?.balance === 'string' ? data.UserData.balance as string : null
    const left = balance ? Number(balance.replace(/[^0-9.-]/g, '')) : NaN
    if (Number.isFinite(left) && left < 1 && c.username !== 'sandbox') return { state: 'no_credit', balance, reason: 'The Africa\'s Talking account has no SMS credit left' }
    return { state: 'ok', balance, reason: null }
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined
    if (status === 401 || status === 403) return { state: 'refused', balance: null, reason: `Africa's Talking refuses the API key for "${c.username}"` }
    return { state: 'unreachable', balance: null, reason: `Africa's Talking did not answer: ${(err as Error).message}`.slice(0, 200) }
  }
}

export async function smsPublicStatus() {
  const c = await smsConfig()
  return { source: c.source, username: c.username, senderId: c.senderId, configured: !!c.apiKey, sandbox: c.username === 'sandbox', health: await smsHealth() }
}

export async function configureSms(input: Record<string, unknown>, userId: string) {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '')
  const s = await readSetting<SmsStored>('sms')
  const username = str('username')
  if (!/^[A-Za-z0-9_.-]{2,60}$/.test(username)) throw new AppError("Enter the Africa's Talking app username", 400)
  const apiKey = str('apiKey') ? seal(str('apiKey')) : s.apiKey
  if (!apiKey) throw new AppError("Enter the Africa's Talking API key", 400)
  const senderId = str('senderId').slice(0, 11)
  if (senderId && !/^[A-Za-z0-9 ]{3,11}$/.test(senderId)) throw new AppError('The sender ID is 3 to 11 letters or digits', 400)
  // Check the key before saving it as the live one
  try {
    await axios.get(`${hostOf(username)}/version1/user`, { params: { username }, headers: { apiKey: open(apiKey), Accept: 'application/json' }, timeout: 10_000 })
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined
    throw new AppError(status === 401 ? "Africa's Talking refused this username and API key" : `Could not check the account: ${(err as Error).message}`, 400)
  }
  await writeSetting('sms', { username, apiKey, senderId, updatedAt: new Date().toISOString() }, userId)
  return smsPublicStatus()
}

export interface SmsResult {
  messageId: string
  status: string
  cost?: string
}

export interface WhatsAppResult {
  messageId: string
  status: string
}

/**
 * NotificationService — Africa's Talking SMS and WhatsApp integration.
 *
 * Calls the Africa's Talking REST API directly via axios rather than
 * their official Node SDK. The SDK (v0.8.0) has a known issue where its
 * internal axios instance sends malformed auth headers that the API
 * rejects with 401, even with valid credentials — verified via direct
 * curl testing against the same endpoint with identical credentials,
 * which succeeds. Calling the REST API directly avoids this entirely.
 */
/**
 * Numbers that must never be texted, e.g. the made-up numbers the smoke test
 * uses (SMS_SUPPRESS_PREFIXES=+2547000000 covers 0700000000-0700000099). Comma-separated +254 prefixes.
 */
function suppressed(phone: string): boolean {
  const n = String(phone ?? '').replace(/\s/g, '').replace(/^0/, '+254').replace(/^254/, '+254')
  return (process.env.SMS_SUPPRESS_PREFIXES ?? '').split(',').map(p => p.trim()).filter(Boolean).some(p => n.startsWith(p))
}

export class NotificationService {

  private baseUrl(username: string): string {
    // Sandbox uses a different host than production
    return hostOf(username)
  }

  async sendSms(phone: string, message: string): Promise<SmsResult> {
    if (suppressed(phone)) {
      logger.info('SMS skipped: test number')
      return { messageId: 'suppressed', status: 'Suppressed' }
    }
    const at = await smsConfig()
    if (!at.apiKey) throw new SmsAccountError('No API key is saved')

    const post = async (senderId: string) => {
      const { data } = await axios.post(
        `${this.baseUrl(at.username)}/version1/messaging`,
        new URLSearchParams({
          username: at.username,
          to: phone,
          message,
          // Sender ID only works in production — sandbox ignores/rejects it
          ...(senderId && at.username !== 'sandbox' ? { from: senderId } : {}),
        }),
        {
          timeout: 10_000,
          headers: {
            apiKey: at.apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
        }
      )

      return data
    }

    try {
      let data = await post(at.senderId)
      let recipient = data?.SMSMessageData?.Recipients?.[0]
      const problem = () => String(recipient?.status ?? data?.SMSMessageData?.Message ?? 'Unknown SMS error')
      // The name is not approved for this account: the text still goes, from the shared number
      if (at.senderId && recipient?.status !== 'Success' && /sender\s*id/i.test(problem())) {
        logger.error(`Africa's Talking refused the sender ID "${at.senderId}"; sending without it`)
        data = await post('')
        recipient = data?.SMSMessageData?.Recipients?.[0]
      }
      if (recipient?.status !== 'Success') {
        logger.error('AT SMS failed: ' + JSON.stringify(data))
        if (/insufficient\s*balance/i.test(problem())) throw new SmsAccountError('The Africa\'s Talking account has no SMS credit left')
        throw new Error(problem())
      }

      logger.info(`SMS sent to ${phone} — messageId: ${recipient.messageId}`)

      return {
        messageId: recipient.messageId,
        status: recipient.status,
        cost: recipient.cost,
      }
    } catch (error) {
      if (error instanceof SmsAccountError) throw error
      const code = axios.isAxiosError(error) ? error.response?.status : undefined
      // Never log the request itself: it carries the API key
      logger.error(`SMS failed to ${phone}: ${code ?? ''} ${(error as Error).message}`)
      if (code === 401 || code === 403) throw new SmsAccountError(`Africa's Talking refuses the API key for "${at.username}"`)
      const msg = axios.isAxiosError(error)
        ? (error.response?.data?.SMSMessageData?.Recipients?.[0]?.status ?? error.message)
        : (error as Error).message
      throw new AppError(`SMS delivery failed: ${msg}`, 502)
    }
  }

  async sendWhatsApp(phone: string, message: string): Promise<WhatsAppResult> {
    if (suppressed(phone)) return { messageId: 'suppressed', status: 'Suppressed' }
    if (!env.africastalking.apiKey) {
      throw new AppError(
        "Africa's Talking not configured — set AT_API_KEY in .env",
        501
      )
    }
    if (!env.africastalking.whatsappSender) {
      throw new AppError(
        'WhatsApp sender not configured — set AT_WHATSAPP_SENDER in .env',
        501
      )
    }

    try {
      const { data } = await axios.post(
        `${this.baseUrl(env.africastalking.username)}/whatsapp/message/send`,
        {
          username: env.africastalking.username,
          productId: env.africastalking.whatsappSender,
          to: phone,
          message: { type: 'text', body: { text: message } },
        },
        {
          timeout: 10_000,
          headers: {
            apiKey: env.africastalking.apiKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
        }
      )

      logger.info(`WhatsApp sent to ${phone}`)

      return {
        messageId: data?.messageId ?? data?.data?.messageId ?? 'unknown',
        status: 'sent',
      }
    } catch (error) {
      logger.error(`WhatsApp failed to ${phone}:`, error)
      const msg = axios.isAxiosError(error)
        ? (error.response?.data?.message ?? error.message)
        : (error as Error).message
      throw new AppError(`WhatsApp delivery failed: ${msg}`, 502)
    }
  }

  /**
   * Render a reminder template replacing placeholders:
   * [Tenant Name], [Unit Number], [Property Name], [Amount Due], [Month]
   */
  renderTemplate(
    template: string,
    vars: {
      tenantName: string
      unitNumber: string
      propertyName: string
      amountDue: number
      month: string
    }
  ): string {
    return template
      .replace(/\[Tenant Name\]/gi, vars.tenantName)
      .replace(/\[Unit Number\]/gi, vars.unitNumber)
      .replace(/\[Property Name\]/gi, vars.propertyName)
      .replace(/\[Amount Due\]/gi, `KES ${vars.amountDue.toLocaleString()}`)
      .replace(/\[Month\]/gi, vars.month)
  }
}
