import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { payLinks } from '@services/payLink'
import { esc, headers, page } from './leasePublic'

/** The page behind the payment link in a rent reminder. No login: the code in the link is the key. */
const router = Router()
router.use(rateLimit({ windowMs: 5 * 60_000, max: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `pay:${(req.path.split('/')[1] || 'root').toLowerCase()}` }))
// Guessing codes for one account (the part before the dash) is counted together
router.use(rateLimit({ windowMs: 60 * 60_000, max: 300, standardHeaders: false, legacyHeaders: false, keyGenerator: (req) => `pay-account:${(req.path.split('/')[1] || 'root').split('-')[0].toLowerCase()}` }))

const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`
const LABEL: Record<string, string> = { rent: 'Rent', water: 'Water', electricity: 'Electricity', service: 'Service charge', penalty: 'Late fee', deposit: 'Deposit', other: 'Other' }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const css = `<style>main{max-width:460px}.due{font-size:38px;font-weight:700;letter-spacing:-.03em;line-height:1.15;margin:2px 0 4px;font-variant-numeric:tabular-nums}
.line{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #EFEFEB;font-size:14px}.line b{font-variant-numeric:tabular-nums}
input[type=tel],input[inputmode=numeric]{width:100%;font:inherit;font-size:17px;padding:12px;border:1px solid #D4D4CF;border-radius:10px}input:focus{outline:2px solid #111418;outline-offset:1px}
.wait{display:none;text-align:center;padding:14px 0}.dot{width:44px;height:44px;margin:0 auto 14px;border-radius:50%;border:3px solid #E4E4E0;border-top-color:#C9A227;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(1turn)}}@media(prefers-reduced-motion:reduce){.dot{animation-duration:3s}}</style>`

router.get('/:code', async (req: Request, res: Response) => {
  headers(res)
  let d: Awaited<ReturnType<typeof payLinks.view>>
  try { d = await payLinks.view(req.params.code) } catch (err) {
    const known = (err as { statusCode?: number }).statusCode === 404
    res.status(known ? 404 : 500).send(page('Pay rent', `<div class="card"><div class="brand">FPESA MarketSync</div><h1>${known ? 'This link is not valid' : 'Something went wrong'}</h1><p class="muted">${known ? 'Ask your agent for a new payment link.' : 'Try again in a minute.'}</p></div>`))
    return
  }
  const code = esc(req.params.code.replace(/[^A-Za-z0-9-]/g, ''))
  const parts = Object.entries(d.breakdown).filter(([, v]) => v > 0).map(([k, v]) => `<div class="line"><span>${LABEL[k] ?? 'Other'}, ${MONTHS[d.month - 1]}</span><b>${kes(v)}</b></div>`).join('')
  res.send(page(`Pay ${d.unit}, ${d.property}`, `${css}
    <div class="card" id="owed"><div class="brand">${esc(d.agency)} · FPESA MarketSync</div>
      <p class="muted" style="margin:0">Hello ${esc(d.firstName)}. ${d.balance > 0 ? 'You owe' : d.credit > 0 ? 'You are paid up, with credit of' : 'You are paid up'}</p>
      ${d.balance > 0 || d.credit > 0 ? `<div class="due">${kes(d.balance || d.credit)}</div>` : ''}
      <p class="muted" style="margin:0 0 12px">${esc(d.unit)}, ${esc(d.property)}</p>
      ${d.balance > 0 ? parts + (d.arrears > 0 ? `<div class="line"><span>From earlier months</span><b>${kes(d.arrears)}</b></div>` : '') : ''}
    </div>
    <div class="card"><form id="f" autocomplete="off">
        <label for="amount" style="margin-top:0">Amount (KES)</label>
        <input id="amount" inputmode="numeric" maxlength="7" value="${d.balance > 0 ? Math.min(Math.round(d.balance), 250000) : ''}" required>
        ${d.balance > 250000 ? '<p class="muted">M-Pesa takes up to KES 250,000 at a time. Pay the rest after this one.</p>' : ''}
        <label for="phone">M-Pesa number</label>
        <input id="phone" type="tel" maxlength="16" placeholder="Your number ending ${esc(d.phoneEnd)}">
        <p class="muted" style="margin:6px 0 0">Leave empty to use the number ending ${esc(d.phoneEnd)}.</p>
        <div class="err" id="err" role="alert"></div>
        <button type="submit" id="go" style="width:100%;margin-top:6px">Pay with M-Pesa</button></form>
      <div class="wait" id="wait" role="status"><div class="dot"></div><b>Check your phone</b><p class="muted">Enter your M-Pesa PIN to finish.</p></div>
      <div class="wait" id="done" role="status"><div class="ok" id="okText"></div></div></div>
    <div class="card" id="menu"><h2>Or pay from M-Pesa or your bank app</h2>
      <div class="line"><span>Paybill</span><b>${esc(d.paybill || 'Ask your agent')}</b></div><div class="line"><span>Account</span><b>${esc(d.account)}</b></div>
      <p class="muted">In your bank app, choose Pay to M-Pesa Paybill, then enter this paybill and account.</p></div>
    <p class="muted" style="text-align:center">Questions? Contact ${esc(d.agency)}${d.agencyPhone ? ` on ${esc(d.agencyPhone)}` : ''}.</p>
<script>(function(){var $=function(i){return document.getElementById(i)},f=$('f'),w=$('wait'),err=$('err'),go=$('go');
function back(m){w.style.display='none';f.style.display='';go.disabled=false;err.textContent=m}
function poll(id,n){fetch('/pay/${code}/status/'+encodeURIComponent(id)).then(function(r){return r.json()}).then(function(j){var s=j.data&&j.data.status;
 if(s==='success'){w.style.display='none';$('okText').textContent='Paid. Receipt '+(j.data.receipt||'')+'. Thank you.';$('done').style.display='block';$('owed').style.display=$('menu').style.display='none';return}
 if(s==='cancelled')return back('The payment was cancelled. Nothing was taken.');if(s==='failed')return back('The payment did not go through. Nothing was taken. Try again, or use the paybill below.');
 if(s==='expired'||n>45)return back('We have not heard from M-Pesa yet. If you entered your PIN, do not pay again: your payment will show here shortly.');setTimeout(function(){poll(id,n+1)},3000)})
 .catch(function(){if(n>45)return back('No connection. If you entered your PIN, do not pay again.');setTimeout(function(){poll(id,n+1)},4000)})}
f.onsubmit=function(e){e.preventDefault();err.textContent='';var a=Number($('amount').value.replace(/[^0-9]/g,''));if(!a){err.textContent='Enter an amount.';return}
 go.disabled=true;fetch('/pay/${code}/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({amount:a,phone:$('phone').value})})
 .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(r){if(!r.ok)return back(r.j.message||'Could not start the payment. Use the paybill below.');f.style.display='none';w.style.display='block';setTimeout(function(){poll(r.j.data.id,0)},4000)})
 .catch(function(){back('No connection. Check your internet and try again.')})}})()</script>`))
})

const fail = (res: Response, err: unknown) => {
  const code = (err as { statusCode?: number }).statusCode ?? 500
  res.status(code).json({ success: false, message: code < 500 ? (err as Error).message : 'M-Pesa could not send the prompt. Pay with the paybill below.' })
}
router.post('/:code/prompt', async (req: Request, res: Response) => {
  try { res.json({ success: true, data: await payLinks.prompt(req.params.code, req.body ?? {}) }) } catch (err) { fail(res, err) }
})
router.get('/:code/status/:id', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store')
  try { res.json({ success: true, data: await payLinks.status(req.params.code, req.params.id) }) } catch (err) { fail(res, err) }
})

export default router
