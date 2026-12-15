/**
 * PaymentController — payment records, manual entries, M-Pesa prompts,
 * and unmatched M-Pesa payments for the signed-in agent.
 */
import { Request, Response, NextFunction } from 'express'
import { PaymentService } from '@services/PaymentService'
import { paymentEngine } from '@services/PaymentEngine'
import { Payment } from '@models/index'

const svc = new PaymentService()

/** GET /api/payments?month=YYYY-MM&propertyId&unitId&tenantId&search&page&pageSize */
export async function listPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { rows, meta } = await svc.list(req.user!.agentId!, req.query as Record<string, unknown>)
    res.json({ success: true, data: rows, meta })
  } catch (err) { next(err) }
}

/** POST /api/payments/manual — cash, bank or an M-Pesa receipt recorded by hand */
export async function createManualPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.createManual(req.user!.agentId!, req.user!.id, req.body) as Awaited<ReturnType<typeof svc.createManual>> & { duplicate?: boolean }
    // 200 when an offline payment was already synced earlier
    res.status(data.duplicate ? 200 : 201).json({ success: true, data, duplicate: !!data.duplicate })
  } catch (err) { next(err) }
}

/** GET /api/payments/summary?month=YYYY-MM */
export async function getSummary(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.summary(req.user!.agentId!, req.query.month as string | undefined)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** PATCH /api/payments/:id/void */
export async function voidPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.voidPayment(req.user!.agentId!, req.params.id, req.body?.reason)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** POST /api/payments/stk-push { unitId, phoneNumber, amount, tenantId? } */
export async function initiateStkPush(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.startStk({
      agentId: req.user!.agentId!,
      unitId: req.body.unitId,
      tenantId: req.body.tenantId ?? null,
      phone: req.body.phoneNumber,
      amount: req.body.amount,
    })
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** GET /api/payments/stk-push/:checkoutRequestId/status */
export async function pollStkStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await svc.stkStatus(req.user!.agentId!, req.params.checkoutRequestId)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** DELETE /api/payments/:id — remove a voided entry for good */
export async function deletePayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const payment = await Payment.findOne({ where: { id: req.params.id, agent_id: req.user!.agentId! } })
    if (!payment) { res.status(404).json({ success: false, message: 'Payment not found' }); return }
    if (!payment.is_voided) {
      res.status(400).json({ success: false, message: 'Only voided payments can be deleted' })
      return
    }
    await payment.destroy()
    res.json({ success: true, message: 'Payment deleted' })
  } catch (err) { next(err) }
}

/** GET /api/payments/unmatched — M-Pesa payments whose account matched no unit */
export async function listUnmatched(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await paymentEngine.listSuspense(req.user!.agentId!)
    res.json({ success: true, data })
  } catch (err) { next(err) }
}

/** POST /api/payments/unmatched/:id/assign { unitId } */
export async function assignUnmatched(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await paymentEngine.assignSuspense(req.params.id, req.body?.unitId, { agentId: req.user!.agentId! })
    res.json({ success: true, data })
  } catch (err) { next(err) }
}
