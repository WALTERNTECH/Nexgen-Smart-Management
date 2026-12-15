import { useState } from 'react'
import { Download, Share, SquarePlus } from 'lucide-react'
import { isIos, useInstall } from '../lib/pwa'
import { Button, Modal } from './ui'
import { cls } from '../lib/format'

/** Installs the app (Android/desktop Chrome/Edge) or shows how to on iPhone. */
export function InstallButton({ variant = 'sidebar', className }: { variant?: 'sidebar' | 'button'; className?: string }) {
  const { deferred, installed, install } = useInstall()
  const [help, setHelp] = useState(false)
  if (installed) return null
  if (!deferred && !isIos()) return null

  const onClick = async () => {
    if (deferred) await install()
    else setHelp(true)
  }

  return (
    <>
      {variant === 'sidebar' ? (
        <button onClick={onClick} className={cls('flex w-full items-center gap-3 rounded-xl border border-gold-400/30 bg-gold-400/10 px-3 py-2.5 text-left text-[13.5px] font-semibold text-gold-100 transition hover:bg-gold-400/20', className)}>
          <Download className="h-4 w-4 text-gold-400" />
          <span className="flex-1">Install the app</span>
        </button>
      ) : (
        <Button variant="gold" icon={<Download className="h-4 w-4" />} onClick={onClick} className={className}>Install the app</Button>
      )}
      <Modal open={help} onClose={() => setHelp(false)} title="Install on your iPhone"
        footer={<Button onClick={() => setHelp(false)}>Got it</Button>}>
        <ol className="space-y-4 text-[14.5px] text-ink-700">
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[13px] font-bold text-white">1</span>
            <span>Open this page in <b>Safari</b> and tap the <Share className="mx-0.5 inline h-4 w-4 align-[-2px]" /> <b>Share</b> button.</span></li>
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[13px] font-bold text-white">2</span>
            <span>Scroll and tap <SquarePlus className="mx-0.5 inline h-4 w-4 align-[-2px]" /> <b>Add to Home Screen</b>.</span></li>
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[13px] font-bold text-white">3</span>
            <span>Tap <b>Add</b>. FPESA MarketSync opens from your home screen like any app.</span></li>
        </ol>
      </Modal>
    </>
  )
}
