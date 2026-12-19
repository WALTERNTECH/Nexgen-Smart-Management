import { Router, Request, Response, NextFunction } from 'express'
import { mpesa } from '@services/MpesaService'
import { paymentEngine } from '@services/PaymentEngine'
import { logger } from '@config/logger'

/**
 * Safaricom callbacks for the platform paybill:
 *   /hooks/pay/:token/c2b/validate   paybill validation (see paymentEngine.validate)
 *   /hooks/pay/:token/c2b/confirm    paybill payment confirmed
 *   /hooks/pay/:token/stk            STK prompt result
 *   /hooks/pay/:token/payout/result  bank payout result
 *   /hooks/pay/:token/payout/timeout bank payout timed out in Safaricom's queue
 *
 * Safaricom does not sign callbacks, so the URLs carry a random token that
 * only Safaricom is given (it is registered with the paybill). A request
 * with any other token is rejected, so no one can fake a payment.
 */
const router = Router({ mergeParams: true })

async function requireToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (await mpesa.isValidHookToken(String(req.params.token ?? ''))) return next()
  } catch (err) {
    logger.error('Hook token check failed', err)
  }
  res.status(404).json({ ResultCode: 1, ResultDesc: 'Not found' })
}

router.use(requireToken)

router.post('/c2b/validate', async (req, res) => {
  res.json(await paymentEngine.validate(req.body ?? {}))
})

router.post('/c2b/confirm', async (req, res) => {
  const b = req.body ?? {}
  // Through FPESA Markets, the answer says whether this was rent at all: only
  // claimed payments go on its rent ledger; the rest stay its own.
  let claimed = true
  const viaGateway = (await mpesa.config().catch(() => null))?.mode === 'gateway'
  try {
    const out = await paymentEngine.recordMpesa({
      source: 'paybill',
      transId: b.TransID,
      amount: Number(b.TransAmount),
      billRef: b.BillRefNumber,
      msisdn: b.MSISDN,
      payerName: [b.FirstName, b.MiddleName, b.LastName].filter(Boolean).join(' ') || null,
      transTime: b.TransTime,
      raw: b,
      noForward: viaGateway,
    })
    claimed = out.suspense?.status !== 'foreign'
  } catch (err) {
    // Still acknowledge: the payment is real; Safaricom retrying will not help.
    // It is never dropped: it waits in Unmatched with the callback as sent.
    logger.error(`C2B confirmation ${b.TransID} could not be recorded`, err)
    await paymentEngine.park(b).catch(e => logger.error(`C2B ${b.TransID} could not even be parked — find it with the statement check`, e))
  }
  res.json({ ResultCode: 0, ResultDesc: 'Success', claimed })
})

router.post('/stk', async (req, res) => {
  try {
    const cb = req.body?.Body?.stkCallback
    if (cb) await paymentEngine.handleStkCallback(cb)
  } catch (err) {
    logger.error('STK callback could not be processed', err)
  }
  res.json({ ResultCode: 0, ResultDesc: 'Success' })
})

router.post('/payout/result', async (req, res) => {
  try {
    await paymentEngine.handlePayoutResult(req.body)
  } catch (err) {
    logger.error('Payout result could not be processed', err)
  }
  res.json({ ResultCode: 0, ResultDesc: 'Success' })
})

router.post('/balance/result', async (req, res) => {
  try { await mpesa.handleBalanceResult(req.body) } catch (err) { logger.error('Balance result could not be processed', err) }
  res.json({ ResultCode: 0, ResultDesc: 'Success' })
})
router.post('/balance/timeout', async (req, res) => {
  try { await mpesa.handleBalanceResult(req.body, true) } catch (err) { logger.error('Balance timeout could not be processed', err) }
  res.json({ ResultCode: 0, ResultDesc: 'Success' })
})

router.post('/payout/timeout', async (req, res) => {
  logger.warn('Payout timed out in the Safaricom queue', req.body?.Result?.ConversationID)
  try {
    await paymentEngine.handlePayoutTimeout(req.body)
  } catch (err) {
    logger.error('Payout timeout could not be processed', err)
  }
  res.json({ ResultCode: 0, ResultDesc: 'Success' })
})

export default router
