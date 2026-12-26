import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { leases, longDate } from '@services/LeaseService'

/**
 * The page a tenant opens from the SMS: read the lease, type their name,
 * draw a signature, sign. No login — the secret in the link is the key,
 * and only its hash is stored.
 */
const router = Router()
// Counted per lease link, not per address: when the brand domain forwards these pages,
// every tenant can arrive from the same forwarding address.
router.use(rateLimit({ windowMs: 5 * 60_000, max: 80, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `lease:${req.path.split('/')[1] || 'root'}` }))

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
const kes = (n: unknown) => `KES ${Math.round(Number(n ?? 0)).toLocaleString('en-KE')}`

export function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111418;background:#F4F4F1}
main{max-width:760px;margin:0 auto;padding:24px 14px 64px}
.card{background:#fff;border:1px solid #E4E4E0;border-radius:8px;padding:20px;margin-bottom:14px}
.brand{font-weight:800;color:#111418;font-size:15px;letter-spacing:-.01em;margin:-20px -20px 18px;padding:13px 20px;background:#111418;color:#fff;border-radius:7px 7px 0 0;border-bottom:4px solid #E3B62F}
h1{font-size:27px;font-weight:800;letter-spacing:-.025em;line-height:1.15;margin:0 0 6px}h2{font-size:18px;font-weight:800;margin:0 0 10px}.muted{color:#4B5563;font-size:15px}
.terms{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}
.terms div{border:1px solid #D4D4CF;border-radius:6px;padding:10px 12px}.terms span{display:block;color:#4B5563;font-size:13.5px}.terms b{font-size:16px}
.doc{white-space:pre-wrap;font-size:15.5px;line-height:1.65;color:#111418;max-height:60vh;overflow:auto;border:1px solid #D4D4CF;border-radius:6px;padding:16px;background:#fff}
label{display:block;font-weight:700;font-size:15px;margin:14px 0 6px}
input[type=text]{width:100%;font:inherit;padding:11px 12px;border:1px solid #6B7280;border-radius:8px;background:#fff}
input[type=text]:focus{outline:2px solid #111418;outline-offset:1px}
.pad{position:relative;border:2px solid #111418;border-radius:8px;background:#fff;touch-action:none}
canvas{display:block;width:100%;height:170px;border-radius:6px;cursor:crosshair}
.pad .hint{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);text-align:center;color:#4B5563;font-size:15px;pointer-events:none}
.row{display:flex;gap:10px;align-items:flex-start;margin-top:14px}.row input{margin-top:4px;width:18px;height:18px}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;background:#111418;color:#fff;border:0;border-radius:8px;padding:14px 22px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
button.ghost{background:transparent;color:#111418;padding:6px 10px;font-weight:700;font-size:15px;text-decoration:underline}
button[disabled]{opacity:.55;cursor:default}.err{color:#9B1C1C;font-size:15px;font-weight:600;margin-top:10px;min-height:1em}
.ok{background:#166534;color:#fff;border-radius:6px;padding:12px 14px;font-weight:600}
.pdf{width:100%;height:70vh;border:1px solid #D4D4CF;border-radius:6px}
@media (max-width:560px){.pdf{display:none}}
</style></head><body><main>${body}</main></body></html>`
}

export function headers(res: Response) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'self'; form-action 'self'")
}

function notFound(res: Response, err: unknown) {
  const code = (err as { statusCode?: number }).statusCode
  const msg = code === 410 ? 'This link has expired. Ask your agent to send the lease again.' : 'This link is not valid. Ask your agent to send the lease again.'
  res.status(code === 410 ? 410 : 404).send(page('Lease not found', `<div class="card"><div class="brand">FPESA MarketSync</div><h1>Lease not available</h1><p class="muted">${esc(msg)}</p></div>`))
}

router.get('/:token', async (req: Request, res: Response) => {
  headers(res)
  let d: Awaited<ReturnType<typeof leases.byToken>>
  try { d = await leases.byToken(req.params.token) } catch (err) { return notFound(res, err) }
  const { lease, tenant, unit, property, agent } = d
  await leases.markViewed(lease).catch(() => undefined)
  const t = lease.terms as Record<string, unknown>
  const token = esc(req.params.token)
  const termsHtml = `<div class="terms">
    <div><span>Tenant</span><b>${esc(tenant.full_name)}</b></div>
    <div><span>Premises</span><b>Unit ${esc(unit.unit_number)}, ${esc(property.name)}</b></div>
    <div><span>Lease starts</span><b>${esc(longDate(lease.start_date))}</b></div>
    <div><span>Lease ends</span><b>${lease.end_date ? esc(longDate(lease.end_date)) : 'No fixed end date'}</b></div>
    <div><span>Monthly rent</span><b>${kes(t.rent)}</b></div>
    <div><span>Deposit</span><b>${kes(t.deposit)}</b></div></div>`
  const docHtml = lease.kind === 'pdf'
    ? `<p class="muted">The agreement is a PDF document. Open it and read it in full before signing.</p>
       <p><a class="btn" href="/lease/${token}/document.pdf" target="_blank" rel="noopener">Open the agreement (PDF)</a></p>
       <iframe class="pdf" src="/lease/${token}/document.pdf" title="Lease agreement"></iframe>`
    : `<div class="doc">${esc(lease.body)}</div>`

  if (lease.status === 'signed') {
    return res.send(page(`${lease.title} — signed`, `
      <div class="card"><div class="brand">${esc(agent.business_name)} · FPESA MarketSync</div>
        <h1>${esc(lease.title)}</h1>
        <div class="ok">Signed by ${esc(lease.signer_name)} on ${esc(longDate(lease.signed_at))}</div>${termsHtml}
        <p style="margin-top:16px"><a class="btn" href="/lease/${token}/signed.pdf">Download your signed copy (PDF)</a></p></div>`))
  }

  res.send(page(lease.title, `
    <div class="card"><div class="brand">${esc(agent.business_name)} · FPESA MarketSync</div>
      <h1>${esc(lease.title)}</h1>
      <p class="muted">Sent to you by ${esc(agent.business_name)}. Read it, then sign at the bottom.</p>${termsHtml}</div>
    <div class="card"><h2>The agreement</h2>${docHtml}</div>
    <div class="card"><h2>Sign</h2>
      <form id="f" autocomplete="off">
        <label for="name">Your full name</label>
        <input type="text" id="name" maxlength="120" value="${esc(tenant.full_name)}" required>
        <label>Your signature <button type="button" class="ghost" id="clear">Clear</button></label>
        <div class="pad"><canvas id="c" aria-label="Signature box: draw your signature"></canvas><div class="hint" id="hint">Sign here with your finger or mouse</div></div>
        <div class="row"><input type="checkbox" id="agree"><label for="agree" style="margin:0;font-weight:400">I have read this agreement and agree to its terms. I understand that signing here is the same as signing on paper.</label></div>
        <div class="err" id="err"></div>
        <button type="submit" id="go" style="margin-top:6px;width:100%">Sign the lease</button>
      </form></div>
    <p class="muted" style="text-align:center">Questions? Contact ${esc(agent.business_name)}${(agent.user as { phone?: string } | undefined)?.phone ? ` on ${esc((agent.user as { phone?: string }).phone)}` : ''}.</p>
<script>
(function(){
  var c=document.getElementById('c'),x=c.getContext('2d'),drawn=false,down=false,last=null;
  function size(){var r=c.getBoundingClientRect(),d=window.devicePixelRatio||1;var img=drawn?c.toDataURL():null;c.width=r.width*d;c.height=r.height*d;x.scale(d,d);x.lineWidth=2.2;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#111418';
    if(img){var i=new Image();i.onload=function(){x.drawImage(i,0,0,r.width,r.height)};i.src=img}}
  size();window.addEventListener('resize',size);
  function pt(e){var r=c.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
  c.addEventListener('pointerdown',function(e){down=true;last=pt(e);c.setPointerCapture(e.pointerId);e.preventDefault()});
  c.addEventListener('pointermove',function(e){if(!down)return;var p=pt(e);x.beginPath();x.moveTo(last.x,last.y);x.lineTo(p.x,p.y);x.stroke();last=p;if(!drawn){drawn=true;document.getElementById('hint').style.display='none'}e.preventDefault()});
  ['pointerup','pointercancel','pointerleave'].forEach(function(n){c.addEventListener(n,function(){down=false})});
  document.getElementById('clear').onclick=function(){x.clearRect(0,0,c.width,c.height);drawn=false;document.getElementById('hint').style.display=''};
  function small(){var o=document.createElement('canvas'),r=c.getBoundingClientRect();o.width=Math.min(600,Math.round(r.width));o.height=Math.round(o.width*r.height/r.width);var ox=o.getContext('2d');ox.fillStyle='#fff';ox.fillRect(0,0,o.width,o.height);ox.drawImage(c,0,0,o.width,o.height);return o.toDataURL('image/png')}
  document.getElementById('f').onsubmit=function(e){e.preventDefault();var err=document.getElementById('err'),go=document.getElementById('go');err.textContent='';
    var name=document.getElementById('name').value.trim();
    if(name.length<3){err.textContent='Type your full name.';return}
    if(!drawn){err.textContent='Draw your signature in the box.';return}
    if(!document.getElementById('agree').checked){err.textContent='Tick the box to confirm you agree.';return}
    go.disabled=true;go.textContent='Signing…';
    fetch('/lease/${token}/sign',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name,signature:small(),agree:true})})
      .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
      .then(function(r){if(r.ok){location.reload()}else{err.textContent=(r.j&&r.j.message)||'Could not sign. Try again.';go.disabled=false;go.textContent='Sign the lease'}})
      .catch(function(){err.textContent='No connection. Check your internet and try again.';go.disabled=false;go.textContent='Sign the lease'})};
})();
</script>`))
})

/** The document as sent (PDF leases: the agency's file; text leases: generated). */
router.get('/:token/document.pdf', async (req: Request, res: Response) => {
  try {
    const { lease } = await leases.byToken(req.params.token)
    const file = await leases.pdf(lease)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', 'inline; filename="lease.pdf"')
    res.setHeader('Cache-Control', 'private, no-store')
    res.send(file)
  } catch (err) { headers(res); notFound(res, err) }
})

router.get('/:token/signed.pdf', async (req: Request, res: Response) => {
  try {
    const { lease } = await leases.byToken(req.params.token)
    if (lease.status !== 'signed') { res.redirect(`/lease/${encodeURIComponent(req.params.token)}`); return }
    const file = await leases.pdf(lease)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', 'attachment; filename="lease-signed.pdf"')
    res.setHeader('Cache-Control', 'private, no-store')
    res.send(file)
  } catch (err) { headers(res); notFound(res, err) }
})

router.post('/:token/sign', async (req: Request, res: Response) => {
  try {
    const data = await leases.sign(req.params.token, req.body ?? {}, { ip: req.ip ?? '', device: String(req.headers['user-agent'] ?? '') })
    res.json({ success: true, data })
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode ?? 500
    res.status(code).json({ success: false, message: code < 500 ? (err as Error).message : 'Could not sign. Try again.' })
  }
})

export default router
