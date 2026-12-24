import axios from 'axios'
import crypto from 'crypto'
import { PlatformSetting } from '@models/index'
import { AppError } from '@middleware/errorHandler'
import { logger } from '@config/logger'
import { redisGet, redisSet, redisDel } from '@config/redis'
import { seal, open } from './secretBox'
import { toMsisdn } from './phone'

/**
 * Safaricom Daraja for the platform paybill.
 *
 * Tenants pay into ONE platform paybill. The admin enters that paybill (and
 * the API keys Safaricom issues with it) once in the console; everything
 * else — URL registration, STK prompts, payouts — runs from here.
 *
 * Until the admin saves a configuration, the sandbox keys from the
 * environment are used so the flows can be exercised.
 */
export type MpesaEnvironment = 'sandbox' | 'production'

export interface MpesaConfig {
  environment: MpesaEnvironment
  shortcode: string
  consumerKey: string
  consumerSecret: string
  passkey: string
  initiatorName: string
  securityCredential: string
  callbackToken: string
  live: boolean
  registeredAt: string | null
  lastCheck: { ok: boolean; at: string; message: string; warning?: boolean } | null
  source: 'console' | 'environment'
  /** Shared paybill: where payments that are not FPESA's are passed on to */
  forwardConfirmUrl: string
  forwardValidateUrl: string
  /** 'gateway': every M-Pesa call goes through FPESA Markets, which owns the paybill's Daraja app */
  mode: 'direct' | 'gateway'
}

/** What FPESA Markets' gateway last said about itself. */
export interface GatewayStatus {
  shortcode?: string
  environment?: string
  prompts?: boolean
  payouts?: boolean
  enabled?: boolean
  paybillRegisteredAt?: string | null
  paybillResult?: string | null
  /** When Safaricom last sent a paybill notice by itself; null = never */
  lastNoticeAt?: string | null
  /** The backup that asks Safaricom for payments every minute */
  pull?: { on: boolean; lastAt?: string | null; lastResult?: string | null }
  totals?: { received: number; relaying: number; paidOut: number; inFlight: number; available: number; unclaimed: number }
  /** The paybill's own accounts (Working, Utility, …) as Safaricom last reported them */
  balance?: { status: 'asked' | 'ok' | 'failed'; at: string; message?: string; accounts?: Array<{ name: string; available: number }> } | null
}

interface StoredGateway {
  url: string
  key: string // sealed
  connectedAt: string
  status?: GatewayStatus | null
  checkedAt?: string
  lastError?: string | null
}

interface StoredConfig {
  environment?: MpesaEnvironment
  shortcode?: string
  consumerKey?: string
  consumerSecret?: string // sealed
  passkey?: string // sealed
  initiatorName?: string
  securityCredential?: string // sealed
  callbackToken?: string
  live?: boolean
  registeredAt?: string | null
  lastCheck?: { ok: boolean; at: string; message: string; warning?: boolean } | null
  forwardConfirmUrl?: string
  forwardValidateUrl?: string
  /** Last paybill balance from Safaricom (also proves the payout initiator works) */
  balance?: BalanceCheck | null
  gateway?: StoredGateway | null
}

export interface BalanceCheck {
  status: 'asked' | 'ok' | 'failed'
  at: string
  ref?: string
  message?: string
  accounts?: Array<{ name: string; available: number }>
}

const SETTINGS_KEY = 'mpesa'
const CONFIG_CACHE_MS = 30_000
let cached: { at: number; config: MpesaConfig } | null = null

/** Only https addresses on the public internet: never this server or a private network. */
export function assertPublicHttps(raw: string): void {
  let u: URL
  try { u = new URL(raw) } catch { throw new AppError('Enter a full web address, starting with https://', 400) }
  if (u.protocol !== 'https:') throw new AppError('The address must start with https://', 400)
  const h = u.hostname.toLowerCase()
  const privateHost = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.startsWith('[') || /^\d+$/.test(h)
  if (privateHost) throw new AppError('Use the public address of the other system', 400)
  if (u.username || u.password) throw new AppError('Do not put a username or password in the address', 400)
}

export function publicApiUrl(): string {
  const url = process.env.API_BASE_URL || process.env.APP_BASE_URL || 'https://nexgen-sms-api.vercel.app'
  return url.replace(/\/+$/, '')
}

/**
 * The address people see in links we send them (lease signing, owner statements).
 * PUBLIC_LINK_URL is the brand domain, which forwards /lease and /owner/report here.
 * M-Pesa callbacks keep using publicApiUrl(): Safaricom must reach the API directly.
 */
export function publicLinkUrl(): string {
  return (process.env.PUBLIC_LINK_URL || publicApiUrl()).replace(/\/+$/, '')
}

function baseUrl(env: MpesaEnvironment): string {
  return env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke'
}

/** Safaricom timestamps are East Africa Time: YYYYMMDDHHmmss */
function timestamp(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date())
  const g = (t: string) => parts.find(p => p.type === t)?.value ?? '00'
  return `${g('year')}${g('month')}${g('day')}${g('hour') === '24' ? '00' : g('hour')}${g('minute')}${g('second')}`
}

async function loadStored(): Promise<StoredConfig> {
  const row = await PlatformSetting.findByPk(SETTINGS_KEY)
  return (row?.value as StoredConfig) ?? {}
}

async function saveStored(value: StoredConfig, userId?: string | null): Promise<void> {
  await PlatformSetting.upsert({ key: SETTINGS_KEY, value, updated_by: userId ?? null })
  cached = null
}

export class MpesaService {
  async config(): Promise<MpesaConfig> {
    if (cached && Date.now() - cached.at < CONFIG_CACHE_MS) return cached.config
    const s = await loadStored()
    let callbackToken = s.callbackToken
    if (!callbackToken) {
      callbackToken = crypto.randomBytes(18).toString('hex')
      await saveStored({ ...s, callbackToken })
    }
    const fromConsole = !!s.shortcode
    const config: MpesaConfig = fromConsole
      ? {
          environment: s.environment ?? 'production',
          shortcode: s.shortcode!,
          consumerKey: s.consumerKey ?? '',
          consumerSecret: open(s.consumerSecret),
          passkey: open(s.passkey),
          initiatorName: s.initiatorName ?? '',
          securityCredential: open(s.securityCredential),
          callbackToken,
          live: !!s.live,
          registeredAt: s.registeredAt ?? null,
          lastCheck: s.lastCheck ?? null,
          source: 'console',
          forwardConfirmUrl: s.forwardConfirmUrl ?? '',
          forwardValidateUrl: s.forwardValidateUrl ?? '',
          mode: 'direct',
        }
      : {
          environment: 'sandbox',
          shortcode: process.env.DARAJA_SHORTCODE || '174379',
          consumerKey: process.env.DARAJA_CONSUMER_KEY || '',
          consumerSecret: process.env.DARAJA_CONSUMER_SECRET || '',
          passkey: process.env.DARAJA_PASSKEY || '',
          initiatorName: process.env.DARAJA_B2C_INITIATOR_NAME || '',
          securityCredential: process.env.DARAJA_B2C_SECURITY_CREDENTIAL || '',
          callbackToken,
          live: false,
          registeredAt: null,
          lastCheck: s.lastCheck ?? null,
          source: 'environment',
          forwardConfirmUrl: s.forwardConfirmUrl ?? '',
          forwardValidateUrl: s.forwardValidateUrl ?? '',
          mode: 'direct',
        }
    if (s.gateway?.url && s.gateway.key) {
      const g = s.gateway.status ?? {}
      config.mode = 'gateway'
      config.source = 'console'
      config.shortcode = g.shortcode ?? ''
      config.environment = g.environment === 'sandbox' ? 'sandbox' : 'production'
      config.live = g.enabled !== false
    }
    cached = { at: Date.now(), config }
    return config
  }

  /** What the admin console shows: never the secrets themselves. */
  async publicStatus() {
    const c = await this.config()
    const hooks = this.hookUrls(c.callbackToken)
    return {
      environment: c.environment,
      shortcode: c.source === 'console' ? c.shortcode : '',
      consumerKey: c.source === 'console' ? c.consumerKey : '',
      initiatorName: c.source === 'console' ? c.initiatorName : '',
      has: {
        consumerSecret: !!c.consumerSecret && c.source === 'console',
        passkey: !!c.passkey && c.source === 'console',
        securityCredential: !!c.securityCredential && c.source === 'console',
      },
      live: c.live,
      source: c.source,
      registeredAt: c.registeredAt,
      lastCheck: c.lastCheck,
      payoutsReady: c.mode === 'gateway' ? !!(await loadStored()).gateway?.status?.payouts : !!(c.initiatorName && c.securityCredential),
      balance: c.mode === 'gateway' ? await this.gatewayBalance() : c.source === 'console' ? (await loadStored()).balance ?? null : null,
      confirmationUrl: hooks.confirm,
      validationUrl: hooks.validate,
      forwardConfirmUrl: c.forwardConfirmUrl,
      forwardValidateUrl: c.forwardValidateUrl,
      mode: c.mode,
      gateway: await this.gatewayView(),
    }
  }

  // ── Through FPESA Markets ───────────────────────────────────────────────
  // Safaricom gives a paybill's payment addresses to one Daraja app only, and
  // the app for this paybill belongs to FPESA Markets. So in this mode nothing
  // here talks to Safaricom: prompts, payouts and fee transfers are asked of
  // FPESA Markets' gateway, which answers exactly like Safaricom would and
  // relays Safaricom's callbacks to the same hooks below. Rent is kept on its
  // own ledger there, apart from trading money.

  private async gatewayView() {
    const g = (await loadStored()).gateway
    if (!g?.url) return null
    return { url: g.url, connectedAt: g.connectedAt, checkedAt: g.checkedAt ?? null, lastError: g.lastError ?? null, status: g.status ?? null }
  }

  private async gatewayCall<T = Record<string, unknown>>(method: 'get' | 'post', path: string, body?: unknown, timeout = 25_000): Promise<T> {
    const g = (await loadStored()).gateway
    if (!g?.url || !g.key) throw new AppError('FPESA Markets is not connected', 503)
    const url = `${g.url.replace(/\/+$/, '')}/${path}`
    const headers = { Authorization: `Bearer ${open(g.key)}`, 'Content-Type': 'application/json' }
    const { data } = method === 'get'
      ? await axios.get(url, { headers, timeout })
      : await axios.post(url, body ?? {}, { headers, timeout })
    return data as T
  }

  /** Readable reason from a gateway refusal. */
  private gatewayReason(err: unknown): string {
    if (axios.isAxiosError(err)) {
      const d = err.response?.data as { message?: string } | undefined
      if (err.response?.status === 401) return 'FPESA Markets refused the connect key — make a new key in the FPESA Markets console and paste it here'
      return String(d?.message ?? err.message).slice(0, 250)
    }
    return String((err as Error)?.message ?? err).slice(0, 250)
  }

  /** Admin pastes the gateway address and connect key: checked, saved, and live at once. */
  async connectGateway(input: { url?: string; key?: string }, userId: string) {
    const url = String(input.url ?? '').trim().replace(/\/+$/, '')
    const s = await loadStored()
    const key = String(input.key ?? '').trim() || (s.gateway?.key ? open(s.gateway.key) : '')
    // A local gateway only for development or a *_test schema (the end-to-end test)
    const local = (process.env.NODE_ENV !== 'production' || /_test$/.test(process.env.DB_SCHEMA ?? '')) &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url + '/')
    if (!local) assertPublicHttps(url)
    if (!/\/api\/gateway\/estate$/.test(url)) throw new AppError('Paste the gateway address from the FPESA Markets console — it ends in /api/gateway/estate', 400)
    if (!/^fpk_[A-Za-z0-9_-]{30,}$/.test(key)) throw new AppError('Paste the connect key from the FPESA Markets console (it starts with fpk_)', 400)
    const hooks = this.hookUrls((await this.config()).callbackToken)
    let status: GatewayStatus
    try {
      const { data } = await axios.post(`${url}/connect`, { confirmUrl: hooks.confirm, validateUrl: hooks.validate }, {
        headers: { Authorization: `Bearer ${key}` }, timeout: 20_000,
      })
      status = data as GatewayStatus
    } catch (err) {
      const reason = axios.isAxiosError(err) && err.response?.status === 401
        ? 'FPESA Markets refused the connect key'
        : axios.isAxiosError(err) && err.response?.status === 403
          ? 'FPESA Markets has the gateway switched off — switch it on in the FPESA Markets console (Payments → Real estate)'
          : this.gatewayReason(err)
      throw new AppError(`Could not connect: ${reason}`, 400)
    }
    const now = new Date().toISOString()
    await saveStored({ ...s, gateway: { url, key: seal(key), connectedAt: now, checkedAt: now, status, lastError: null } }, userId)
    logger.info(`M-Pesa now goes through FPESA Markets (${new URL(url).host}) — set by ${userId}`)
    return this.publicStatus()
  }

  async disconnectGateway(userId: string) {
    const s = await loadStored()
    await saveStored({ ...s, gateway: null }, userId)
    logger.info(`FPESA Markets gateway disconnected by ${userId}`)
    return this.publicStatus()
  }

  /** The paybill's accounts from FPESA Markets, with its rent ledger alongside. */
  private async gatewayBalance(): Promise<BalanceCheck | null> {
    const asked = (await loadStored()).balance?.status === 'asked'
    const g = await this.gatewayStatus(asked)
    const b = g?.balance
    const ledger = g?.totals ? [{ name: 'Rent on hand (FPESA Markets ledger)', available: g.totals.available }] : []
    if (b?.status === 'ok') return { status: 'ok', at: b.at, accounts: [...(b.accounts ?? []), ...ledger] }
    if (b?.status === 'failed') return { status: 'failed', at: b.at, message: b.message }
    if (b?.status === 'asked' || asked) return { status: 'asked', at: b?.at ?? new Date().toISOString() }
    return ledger.length ? { status: 'ok', at: new Date().toISOString(), accounts: ledger } : null
  }

  /** Fresh word from the gateway, at most once a minute unless forced. */
  private async gatewayStatus(force = false): Promise<GatewayStatus | null> {
    const s = await loadStored()
    const g = s.gateway
    if (!g?.url) return null
    if (!force && g.checkedAt && Date.now() - Date.parse(g.checkedAt) < 60_000 && g.status) return g.status
    try {
      const status = await this.gatewayCall<GatewayStatus>('get', 'status', undefined, 12_000)
      await saveStored({ ...s, gateway: { ...g, status, checkedAt: new Date().toISOString(), lastError: null } })
      return status
    } catch (err) {
      await saveStored({ ...s, gateway: { ...g, checkedAt: new Date().toISOString(), lastError: this.gatewayReason(err) } })
      return g.status ?? null
    }
  }

  /**
   * A payment Safaricom never announced (seen on the statement or the tenant's
   * SMS). Through FPESA Markets it is not recorded here directly: FPESA Markets
   * confirms the receipt with Safaricom first, puts it on the rent ledger, and
   * sends it here like the missing notice — so its payout is covered there.
   */
  async claimReceipt(input: { receipt?: unknown; account?: unknown; amount?: unknown; msisdn?: unknown; payerName?: unknown; transTime?: unknown }, opts: { strict?: boolean } = {}) {
    // strict (the recovery forms): the account must be a real unit. Statement check is not
    // strict: a tenant's wrong account must still come in, to Unmatched, to be assigned.
    const strict = opts.strict !== false
    if ((await this.config()).mode !== 'gateway') throw new AppError('This check runs through FPESA Markets. Without it, add missed payments with Statement check.', 400)
    const receipt = String(input.receipt ?? '').trim().toUpperCase().replace(/\s/g, '')
    const account = String(input.account ?? '').trim()
    if (!/^[A-Z0-9]{8,12}$/.test(receipt)) throw new AppError('Enter the M-Pesa receipt, e.g. SLK7Q2M4XP', 400)
    if (!account) throw new AppError('Enter the account number the tenant paid with, e.g. KA27A20', 400)
    // A mistyped account would land the money in Unmatched: say so before asking Safaricom
    const { paymentEngine } = await import('./PaymentEngine')
    if (strict && (await paymentEngine.resolveAccount(account)).kind !== 'unit') throw new AppError(await paymentEngine.accountProblem(account), 400)
    try {
      return await this.gatewayCall<{ status: string; note?: string }>('post', 'claim', {
        receipt, account, amount: Number(input.amount ?? 0) || 0, msisdn: input.msisdn ?? '', payerName: input.payerName ?? '', transTime: input.transTime ?? '', strict,
      })
    } catch (err) {
      throw new AppError(this.gatewayReason(err), axios.isAxiosError(err) && err.response?.status && err.response.status < 500 ? 400 : 502)
    }
  }

  /** How a receipt check ended: confirmed, refused (with Safaricom's reason), or still waiting. */
  async claimStatus(receiptIn: unknown): Promise<{ status: 'waiting' | 'recorded' | 'unmatched' | 'refused'; amount?: number; note?: string | null }> {
    const receipt = String(receiptIn ?? '').trim().toUpperCase()
    if (!/^[A-Z0-9]{8,12}$/.test(receipt)) throw new AppError('Enter the M-Pesa receipt, e.g. SLK7Q2M4XP', 400)
    const { Payment } = await import('@models/index')
    const paid = await Payment.findOne({ where: { mpesa_receipt: receipt, is_voided: false, split_confirmed: true } })
    if (paid) return { status: 'recorded', amount: paid.gross_amount }
    try {
      const r = await this.gatewayCall<{ status: string; amount?: number; note?: string | null }>('post', 'claim/status', { receipt }, 12_000)
      if (r.status === 'rejected') return { status: 'refused', note: r.note }
      if (r.status === 'claimed' || r.status === 'not_ours') return { status: 'unmatched', amount: r.amount }
      return { status: 'waiting', note: r.note }
    } catch (err) {
      throw new AppError(this.gatewayReason(err), 502)
    }
  }

  /** A payout checked on the statement: FPESA Markets settles its ledger the same way. */
  async settleRemote(ids: Array<string | null | undefined>, outcome: 'sent' | 'failed', key?: string): Promise<void> {
    if ((await this.config()).mode !== 'gateway') return
    const list = ids.filter(Boolean) as string[]
    if (!list.length && !key) return
    await this.gatewayCall('post', 'payout/resolve', { ids: list, key, outcome, note: 'Settled in FPESA MarketSync' })
      .catch(err => logger.warn(`FPESA Markets could not settle payout ${list[0]}: ${this.gatewayReason(err)}`))
  }

  hookUrls(token: string) {
    const base = `${publicApiUrl()}/hooks/pay/${token}`
    return {
      validate: `${base}/c2b/validate`,
      confirm: `${base}/c2b/confirm`,
      stk: `${base}/stk`,
      payoutResult: `${base}/payout/result`,
      payoutTimeout: `${base}/payout/timeout`,
      balanceResult: `${base}/balance/result`,
      balanceTimeout: `${base}/balance/timeout`,
    }
  }

  async isValidHookToken(token: string): Promise<boolean> {
    const c = await this.config()
    return !!token && token.length === c.callbackToken.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(c.callbackToken))
  }

  /**
   * Saves the admin's settings, checks the keys with Safaricom, registers the
   * paybill's confirmation URL, and switches live payments on.
   */
  async configure(input: {
    shortcode: string
    environment?: MpesaEnvironment
    consumerKey?: string
    consumerSecret?: string
    passkey?: string
    initiatorName?: string
    securityCredential?: string
  }, userId: string) {
    const shortcode = String(input.shortcode ?? '').trim()
    if (!/^\d{5,7}$/.test(shortcode)) throw new AppError('Enter the paybill number: 5 to 7 digits', 400)
    const s = await loadStored()
    const credential = input.securityCredential?.replace(/\s/g, '') ?? ''
    if (credential && !(credential.length >= 300 && /^[A-Za-z0-9+/]+={0,2}$/.test(credential))) {
      throw new AppError('The security credential is the long encrypted text (about 344 characters) that the Daraja portal makes from the initiator password — not the password itself. On the Daraja portal, open your app, find "Security Credentials", enter the initiator password and copy the result here.', 400)
    }
    const next: StoredConfig = {
      ...s,
      environment: input.environment === 'sandbox' ? 'sandbox' : 'production',
      shortcode,
      consumerKey: input.consumerKey?.trim() || s.consumerKey,
      consumerSecret: input.consumerSecret?.trim() ? seal(input.consumerSecret.trim()) : s.consumerSecret,
      passkey: input.passkey?.trim() ? seal(input.passkey.trim()) : s.passkey,
      initiatorName: input.initiatorName?.trim() || s.initiatorName,
      securityCredential: credential ? seal(credential) : s.securityCredential,
      live: false,
    }
    if (!next.consumerKey || !next.consumerSecret) {
      throw new AppError('Enter the consumer key and consumer secret from the Daraja portal for this paybill', 400)
    }
    await saveStored(next, userId)
    await redisDel('mpesa:token')

    // 1. Keys work?
    let token: string
    try {
      token = await this.token()
    } catch {
      await saveStored({ ...next, lastCheck: { ok: false, at: new Date().toISOString(), message: 'Safaricom rejected the consumer key/secret' } }, userId)
      throw new AppError('Safaricom rejected the consumer key and secret — check them on the Daraja portal', 400)
    }
    // 2. Register where Safaricom sends each paybill payment
    let registration: 'registered' | 'already' | 'refused' = 'refused'
    let refusal = ''
    try {
      registration = await this.registerC2B(token)
    } catch (err) {
      refusal = (err as Error).message
    }
    if (registration === 'refused') {
      // The keys work, so they are kept and switched on (prompts and payouts use them).
      // Only the payment addresses still need registering.
      const hooks = this.hookUrls((await this.config()).callbackToken)
      const message = `Keys work and are saved. Safaricom refused to register the payment addresses ("${refusal.slice(0, 120)}"). This usually means the Daraja app for these keys does not have the C2B / Register URL product for paybill ${shortcode}. Fix: on the Daraja portal, open this app and add the M-Pesa C2B product for this paybill (Go Live), then save again — or email Safaricom (apisupport@safaricom.co.ke) asking them to register Confirmation URL ${hooks.confirm} and Validation URL ${hooks.validate} for paybill ${shortcode}. If another system (another app or business) already registered this paybill, Safaricom sends payments only there: either ask that system to forward payments whose account starts with an FPESA pay code to the Confirmation URL above, or ask Safaricom to move the registration to FPESA and set that system's address on Other businesses. Until then, paybill payments will not reach FPESA by themselves; use Statement check to add them.`
      await saveStored({ ...next, live: true, registeredAt: null, lastCheck: { ok: true, warning: true, at: new Date().toISOString(), message } }, userId)
      logger.warn(`M-Pesa keys saved, C2B registration refused: ${refusal}`)
      if (next.initiatorName && next.securityCredential) await this.checkBalance().catch(() => undefined)
      return this.publicStatus()
    }
    const done: StoredConfig = {
      ...next,
      live: true,
      registeredAt: new Date().toISOString(),
      lastCheck: registration === 'already'
        ? { ok: true, warning: true, at: new Date().toISOString(), message: 'Connected. Safaricom says this paybill already had payment URLs registered. If they are FPESA\'s from an earlier save, all is well. If another system registered them, payments will not reach FPESA until Safaricom points the paybill to the FPESA URLs below.' }
        : { ok: true, at: new Date().toISOString(), message: 'Connected — payments are live' },
    }
    await saveStored(done, userId)
    // 3. Payout login works? Asking for the balance needs the initiator, so it proves it
    if (next.initiatorName && next.securityCredential) {
      await this.checkBalance().catch(err => logger.warn(`Balance check after setup failed: ${(err as Error).message}`))
    }
    logger.info(`M-Pesa configured — paybill ${shortcode} (${done.environment}) by ${userId}`)
    return this.publicStatus()
  }

  /**
   * Shared paybill: payments whose account number is not an FPESA one are
   * passed on to the other business's own system at these addresses.
   */
  async setForwarding(input: { confirmUrl?: string; validateUrl?: string }, userId: string) {
    const clean = (u?: string) => {
      const v = String(u ?? '').trim()
      if (!v) return ''
      assertPublicHttps(v)
      return v
    }
    const s = await loadStored()
    await saveStored({ ...s, forwardConfirmUrl: clean(input.confirmUrl), forwardValidateUrl: clean(input.validateUrl) }, userId)
    logger.info(`M-Pesa forwarding updated by ${userId}`)
    return this.publicStatus()
  }

  async disable(userId: string) {
    const s = await loadStored()
    await saveStored({ ...s, live: false, lastCheck: { ok: false, at: new Date().toISOString(), message: 'Payments switched off by an admin' } }, userId)
    return this.publicStatus()
  }

  async token(): Promise<string> {
    const c = await this.config()
    const cacheKey = 'mpesa:token'
    const hit = await redisGet(cacheKey)
    if (hit) {
      const [forCode, tok] = hit.split('|')
      if (forCode === `${c.environment}:${c.shortcode}:${c.consumerKey.slice(0, 6)}` && tok) return tok
    }
    if (!c.consumerKey || !c.consumerSecret) {
      throw new AppError('M-Pesa is not set up yet — the admin needs to add the paybill in the console', 503)
    }
    const auth = Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString('base64')
    const { data } = await axios.get(`${baseUrl(c.environment)}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${auth}` }, timeout: 10_000,
    })
    const tok = data.access_token as string
    await redisSet(cacheKey, `${c.environment}:${c.shortcode}:${c.consumerKey.slice(0, 6)}|${tok}`, Math.max(Number(data.expires_in ?? 3600) - 120, 60))
    return tok
  }

  /** Returns "already" when Safaricom says the paybill already has URLs registered. */
  private async registerC2B(token: string): Promise<'registered' | 'already'> {
    const c = await this.config()
    const hooks = this.hookUrls(c.callbackToken)
    const body = { ShortCode: c.shortcode, ResponseType: 'Completed', ConfirmationURL: hooks.confirm, ValidationURL: hooks.validate }
    const headers = { Authorization: `Bearer ${token}` }
    const reason = (err: unknown) => {
      const data = axios.isAxiosError(err) ? err.response?.data : null
      return String((data as { errorMessage?: string; ResponseDescription?: string })?.errorMessage
        ?? (data as { ResponseDescription?: string })?.ResponseDescription ?? (err as Error).message)
    }
    // Safaricom answers "already registered" when the paybill has URLs. They may be
    // ours from an earlier save, or another system's on a shared paybill.
    const already = (m: string) => /already\s+registered/i.test(m)
    try {
      await axios.post(`${baseUrl(c.environment)}/mpesa/c2b/v2/registerurl`, body, { headers, timeout: 15_000 })
      return 'registered'
    } catch (err) {
      if (already(reason(err))) return 'already'
      // v2 refuses with "Invalid Access Token" for some apps: try v1 with a fresh token
      await redisDel('mpesa:token')
      const fresh = await this.token().catch(() => token)
      try {
        await axios.post(`${baseUrl(c.environment)}/mpesa/c2b/v1/registerurl`, body, { headers: { Authorization: `Bearer ${fresh}` }, timeout: 15_000 })
        return 'registered'
      } catch (err2) {
        const m = reason(err2)
        if (already(m)) return 'already'
        throw new Error(m || reason(err))
      }
    }
  }

  /**
   * Asks Safaricom for the paybill's balance. The answer comes back to the
   * balance hook a few seconds later; a refusal there means the initiator
   * name or security credential is wrong, so payouts would fail too.
   */
  async checkBalance(): Promise<BalanceCheck> {
    if ((await this.config()).mode === 'gateway') {
      // FPESA Markets asks Safaricom for the paybill's real accounts; the answer follows in seconds
      let check: BalanceCheck
      try {
        const r = await this.gatewayCall<{ status?: string; at?: string; message?: string }>('post', 'balance')
        check = r.status === 'failed'
          ? { status: 'failed', at: new Date().toISOString(), message: r.message ?? 'Safaricom refused the balance check' }
          : { status: 'asked', at: new Date().toISOString() }
      } catch (err) {
        check = { status: 'failed', at: new Date().toISOString(), message: this.gatewayReason(err) }
      }
      const s = await loadStored()
      await saveStored({ ...s, balance: check })
      return check
    }
    const c = await this.config()
    if (!c.initiatorName || !c.securityCredential) throw new AppError('Add the initiator name and security credential first', 400)
    const token = await this.token()
    const hooks = this.hookUrls(c.callbackToken)
    let check: BalanceCheck
    try {
      const { data } = await axios.post(`${baseUrl(c.environment)}/mpesa/accountbalance/v1/query`, {
        Initiator: c.initiatorName, SecurityCredential: c.securityCredential, CommandID: 'AccountBalance',
        PartyA: c.shortcode, IdentifierType: '4', Remarks: 'FPESA balance check',
        QueueTimeOutURL: hooks.balanceTimeout, ResultURL: hooks.balanceResult,
      }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 })
      check = String(data.ResponseCode) === '0'
        ? { status: 'asked', at: new Date().toISOString(), ref: String(data.ConversationID ?? data.OriginatorConversationID ?? '') }
        : { status: 'failed', at: new Date().toISOString(), message: String(data.ResponseDescription ?? 'Refused') }
    } catch (err) {
      const d = axios.isAxiosError(err) ? err.response?.data as { errorMessage?: string } | undefined : undefined
      check = { status: 'failed', at: new Date().toISOString(), message: String(d?.errorMessage ?? (err as Error).message).slice(0, 250) }
    }
    const s = await loadStored()
    await saveStored({ ...s, balance: check })
    return check
  }

  async handleBalanceResult(body: { Result?: { ResultCode?: number | string; ResultDesc?: string; ConversationID?: string; ResultParameters?: { ResultParameter?: Array<{ Key?: string; Value?: unknown }> | { Key?: string; Value?: unknown } } } }, timedOut = false): Promise<void> {
    const r = body?.Result
    if (!r) return
    const s = await loadStored()
    if (s.balance?.ref && r.ConversationID && s.balance.ref !== r.ConversationID) return
    const at = new Date().toISOString()
    if (timedOut) { await saveStored({ ...s, balance: { status: 'failed', at, message: 'Safaricom’s queue timed out — try again' } }); return }
    if (Number(r.ResultCode) !== 0) {
      const code = String(r.ResultCode)
      const message = code === '2001'
        ? 'Safaricom refused the initiator name or security credential. Payouts will fail until they are corrected.'
        : `Safaricom: ${r.ResultDesc ?? 'refused'}`
      await saveStored({ ...s, balance: { status: 'failed', at, message } })
      return
    }
    const params = r.ResultParameters?.ResultParameter
    const list = Array.isArray(params) ? params : params ? [params] : []
    const raw = String(list.find(p => p.Key === 'AccountBalance')?.Value ?? '')
    // "Working Account|KES|1000.00|1000.00|0.00|0.00&Utility Account|KES|…"
    const accounts = raw.split('&').map(part => part.split('|')).filter(p => p.length >= 3)
      .map(p => ({ name: p[0].trim(), available: Number(p[2]) || 0 }))
    await saveStored({ ...s, balance: { status: 'ok', at, accounts } })
  }

  /** Sends the M-Pesa PIN prompt to a tenant's phone. */
  async stkPush(input: { phone: string; amount: number; account: string; description: string }) {
    const c = await this.config()
    if (c.mode === 'gateway') {
      const msisdn = toMsisdn(input.phone)
      try {
        const data = await this.gatewayCall('post', 'stk', {
          phone: msisdn, amount: Math.round(input.amount), account: input.account.slice(0, 12),
          description: input.description.slice(0, 13), returnUrl: this.hookUrls(c.callbackToken).stk,
        })
        if (String(data.ResponseCode) !== '0' || !data.CheckoutRequestID) throw new AppError(String(data.ResponseDescription ?? 'M-Pesa prompt failed'), 502)
        return { checkoutRequestId: String(data.CheckoutRequestID), merchantRequestId: String(data.MerchantRequestID ?? ''), msisdn }
      } catch (err) {
        if (err instanceof AppError) throw err
        logger.error('STK push through FPESA Markets failed', this.gatewayReason(err))
        throw new AppError(`Could not send the M-Pesa prompt: ${this.gatewayReason(err)}`, 502)
      }
    }
    if (c.source === 'console' && !c.live) throw new AppError('M-Pesa payments are switched off — the admin needs to finish setup', 503)
    if (!c.passkey) throw new AppError('M-Pesa prompts need the Lipa na M-Pesa passkey — the admin adds it in the console', 503)
    const token = await this.token()
    const ts = timestamp()
    const password = Buffer.from(`${c.shortcode}${c.passkey}${ts}`).toString('base64')
    const msisdn = toMsisdn(input.phone)
    try {
      const { data } = await axios.post(`${baseUrl(c.environment)}/mpesa/stkpush/v1/processrequest`, {
        BusinessShortCode: c.shortcode,
        Password: password,
        Timestamp: ts,
        TransactionType: 'CustomerPayBillOnline',
        Amount: Math.round(input.amount),
        PartyA: msisdn,
        PartyB: c.shortcode,
        PhoneNumber: msisdn,
        CallBackURL: this.hookUrls(c.callbackToken).stk,
        AccountReference: input.account.slice(0, 12),
        TransactionDesc: input.description.slice(0, 13),
      }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 })
      if (String(data.ResponseCode) !== '0') throw new AppError(data.ResponseDescription ?? 'M-Pesa prompt failed', 502)
      return { checkoutRequestId: data.CheckoutRequestID as string, merchantRequestId: data.MerchantRequestID as string, msisdn }
    } catch (err) {
      if (err instanceof AppError) throw err
      const data = axios.isAxiosError(err) ? err.response?.data as { errorMessage?: string } : null
      logger.error('STK push failed', data ?? err)
      throw new AppError(data?.errorMessage ?? 'Could not send the M-Pesa prompt — try again', 502)
    }
  }

  async stkQuery(checkoutRequestId: string): Promise<{ resultCode: string; resultDesc: string }> {
    const c = await this.config()
    if (c.mode === 'gateway') {
      const data = await this.gatewayCall('post', 'stk/query', { checkoutRequestId })
      return { resultCode: String(data.ResultCode), resultDesc: String(data.ResultDesc ?? '') }
    }
    const token = await this.token()
    const ts = timestamp()
    const password = Buffer.from(`${c.shortcode}${c.passkey}${ts}`).toString('base64')
    const { data } = await axios.post(`${baseUrl(c.environment)}/mpesa/stkpushquery/v1/query`, {
      BusinessShortCode: c.shortcode, Password: password, Timestamp: ts, CheckoutRequestID: checkoutRequestId,
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 })
    return { resultCode: String(data.ResultCode), resultDesc: String(data.ResultDesc ?? '') }
  }

  /** Payouts need the initiator credentials as well as the keys. */
  async payoutsReady(): Promise<{ ready: boolean; reason?: string }> {
    const c = await this.config()
    if (c.mode === 'gateway') {
      const g = await this.gatewayStatus()
      if (!g) return { ready: false, reason: 'FPESA Markets did not answer' }
      if (g.enabled === false) return { ready: false, reason: 'FPESA Markets has the real-estate gateway switched off' }
      if (!g.payouts) return { ready: false, reason: 'Payouts are not set up on FPESA Markets yet' }
      return { ready: true }
    }
    if (c.source === 'console' && !c.live) return { ready: false, reason: 'M-Pesa payments are not live yet' }
    if (!c.consumerKey || !c.consumerSecret) return { ready: false, reason: 'M-Pesa keys are not set up' }
    if (!c.initiatorName || !c.securityCredential) return { ready: false, reason: 'Payout initiator is not set up' }
    return { ready: true }
  }

  /**
   * Business-to-business payment from the platform paybill to the agent's
   * bank paybill, with the agent's account number as the reference.
   */
  /**
   * Business-to-customer payment from the platform paybill to an M-Pesa number
   * (agents or the owner who chose "M-Pesa" as their payout). Through FPESA
   * Markets it is the gateway's B2C, which this paybill's API user is allowed.
   */
  /** A payout whose answer was lost: what FPESA Markets knows about it, by its key. */
  async payoutStatus(key: string): Promise<{ status: string; note: string | null; receipt: string | null; conversationId: string | null; charge: number }> {
    return this.gatewayCall('post', 'payout/status', { key }, 15_000)
  }

  async payToPhone(input: { amount: number; phone: string; remarks: string; key?: string; charge?: number }) {
    const c = await this.config()
    const hooks = this.hookUrls(c.callbackToken)
    const phone = toMsisdn(input.phone)
    if (c.mode === 'gateway') {
      const data = await this.gatewayCall('post', 'payout', {
        channel: 'mpesa', key: input.key ?? `x-${crypto.randomBytes(12).toString('hex')}`,
        amount: Math.round(input.amount), phone, remarks: input.remarks.slice(0, 100),
        resultUrl: hooks.payoutResult, timeoutUrl: hooks.payoutTimeout, charge: Math.round(input.charge ?? 0),
      }, 28_000)
      if (String(data.ResponseCode) !== '0') throw new Error(String(data.ResponseDescription ?? 'Payout request rejected'))
      return { conversationId: String(data.ConversationID ?? data.OriginatorConversationID), originatorId: String(data.OriginatorConversationID ?? '') }
    }
    const token = await this.token()
    const originator = `FP-${crypto.randomBytes(12).toString('hex')}`
    const { data } = await axios.post(`${baseUrl(c.environment)}/mpesa/b2c/v3/paymentrequest`, {
      OriginatorConversationID: originator,
      InitiatorName: c.initiatorName,
      SecurityCredential: c.securityCredential,
      CommandID: 'BusinessPayment',
      Amount: Math.round(input.amount),
      PartyA: c.shortcode,
      PartyB: phone,
      Remarks: input.remarks.slice(0, 100),
      QueueTimeOutURL: hooks.payoutTimeout,
      ResultURL: hooks.payoutResult,
      Occasion: 'Payout',
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 8_000 })
    if (String(data.ResponseCode) !== '0') throw new Error(data.ResponseDescription ?? 'Payout request rejected')
    return { conversationId: String(data.ConversationID ?? originator), originatorId: String(data.OriginatorConversationID ?? originator) }
  }

  async payToPaybill(input: { amount: number; paybill: string; account: string; remarks: string; key?: string; charge?: number }) {
    const c = await this.config()
    if (c.mode === 'gateway') {
      const hooks = this.hookUrls(c.callbackToken)
      // Errors are left as they come: a 4xx means FPESA Markets (or Safaricom)
      // definitely did not send it; a 5xx or no answer means it may have.
      const data = await this.gatewayCall('post', 'payout', {
        key: input.key ?? `x-${crypto.randomBytes(12).toString('hex')}`,
        amount: Math.round(input.amount), paybill: input.paybill, account: input.account.slice(0, 13),
        remarks: input.remarks.slice(0, 100), resultUrl: hooks.payoutResult, timeoutUrl: hooks.payoutTimeout,
        charge: Math.round(input.charge ?? 0),
      }, 28_000)
      if (String(data.ResponseCode) !== '0') throw new Error(String(data.ResponseDescription ?? 'Payout request rejected'))
      return { conversationId: String(data.ConversationID), originatorId: String(data.OriginatorConversationID) }
    }
    const token = await this.token()
    const hooks = this.hookUrls(c.callbackToken)
    const { data } = await axios.post(`${baseUrl(c.environment)}/mpesa/b2b/v1/paymentrequest`, {
      Initiator: c.initiatorName,
      SecurityCredential: c.securityCredential,
      CommandID: 'BusinessPayBill',
      SenderIdentifierType: '4',
      RecieverIdentifierType: '4',
      Amount: Math.round(input.amount),
      PartyA: c.shortcode,
      PartyB: input.paybill,
      AccountReference: input.account.slice(0, 13),
      Remarks: input.remarks.slice(0, 100),
      QueueTimeOutURL: hooks.payoutTimeout,
      ResultURL: hooks.payoutResult,
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 8_000 })
    if (String(data.ResponseCode) !== '0') throw new Error(data.ResponseDescription ?? 'Payout request rejected')
    return { conversationId: String(data.ConversationID), originatorId: String(data.OriginatorConversationID) }
  }
}

export const mpesa = new MpesaService()
