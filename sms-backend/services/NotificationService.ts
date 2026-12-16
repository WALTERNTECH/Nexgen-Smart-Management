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

export async function smsPublicStatus() {
  const c = await smsConfig()
  return { source: c.source, username: c.username, senderId: c.senderId, configured: !!c.apiKey, sandbox: c.username === 'sandbox' }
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
  const base = username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com'
  try {
    await axios.get(`${base}/version1/user`, { params: { username }, headers: { apiKey: open(apiKey), Accept: 'application/json' }, timeout: 10_000 })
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
    return username === 'sandbox'
      ? 'https://api.sandbox.africastalking.com'
      : 'https://api.africastalking.com'
  }

  async sendSms(phone: string, message: string): Promise<SmsResult> {
    if (suppressed(phone)) {
      logger.info('SMS skipped: test number')
      return { messageId: 'suppressed', status: 'Suppressed' }
    }
    const at = await smsConfig()
    if (!at.apiKey) {
      throw new AppError(
        "SMS is not set up — add the Africa's Talking account in the admin console",
        501
      )
    }

    try {
      const { data } = await axios.post(
        `${this.baseUrl(at.username)}/version1/messaging`,
        new URLSearchParams({
          username: at.username,
          to: phone,
          message,
          // Sender ID only works in production — sandbox ignores/rejects it
          ...(at.senderId && at.username !== 'sandbox'
            ? { from: at.senderId }
            : {}),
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

      const recipient = data.SMSMessageData?.Recipients?.[0]

      // Debug — log the full AT response so we can see exactly what's returned
      logger.debug(`AT SMS raw response: ${JSON.stringify(data)}`)
      logger.debug(`AT recipient: ${JSON.stringify(recipient)}`)

      // Log full response for debugging
      logger.info('AT SMS raw response: ' + JSON.stringify(data))
      if (!recipient || recipient.status !== 'Success') {
        const errMsg = recipient?.status ?? data?.SMSMessageData?.Message ?? 'Unknown SMS error'
        logger.error('AT SMS failed — recipient: ' + JSON.stringify(recipient) + ' full: ' + JSON.stringify(data))
        throw new Error(errMsg)
      }

      logger.info(`SMS sent to ${phone} — messageId: ${recipient.messageId}`)

      return {
        messageId: recipient.messageId,
        status: recipient.status,
        cost: recipient.cost,
      }
    } catch (error) {
      logger.error(`SMS failed to ${phone}:`, error)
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
