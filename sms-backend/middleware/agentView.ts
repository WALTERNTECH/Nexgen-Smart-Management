import { Request, Response, NextFunction } from 'express'

/**
 * What agents and landlords receive never itemises the platform's own cut:
 * that belongs to the admin console. Where a sum needs it to add up, it is part
 * of one figure, `fees_total`. The price itself is stated in the terms.
 */
const HIDDEN = new Set(['platform_fee', 'platform_fees', 'platform_fee_percent', 'platformFeePercent', 'platform_fee_total', 'platformFeeTotal', 'fee_sweep_id'])

export function hidePlatformFee(body: unknown): unknown {
  if (body === undefined) return body
  return JSON.parse(JSON.stringify(body, (key, v) => {
    if (HIDDEN.has(key)) return undefined
    if (v && typeof v === 'object' && 'platform_fee_total' in v) {
      return { ...v, fees_total: Number(v.platform_fee_total ?? 0) + Number(v.agent_fee_amount ?? 0) }
    }
    return v
  }))
}

export function agentView(req: Request, res: Response, next: NextFunction): void {
  if (/^\/admin/.test(req.path)) return next()
  const send = res.json.bind(res)
  res.json = (body?: unknown) => send(hidePlatformFee(body))
  next()
}
