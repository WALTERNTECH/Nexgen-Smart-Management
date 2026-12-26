import { useState } from 'react'
import { Share, SquarePlus } from 'lucide-react'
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
        <button onClick={onClick} className={cls('flex h-11 w-full items-center justify-center rounded-lg bg-ink-700 text-[14.5px] font-bold text-white hover:bg-ink-600', className)}>
          <span>Install the app</span>
        </button>
      ) : (
        <Button variant="gold" onClick={onClick} className={className}>Install the app</Button>
      )}
      <Modal open={help} onClose={() => setHelp(false)} title="Install on your iPhone"
        footer={<Button onClick={() => setHelp(false)}>Got it</Button>}>
        <ol className="space-y-4 text-[15px] text-ink-700">
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-ink-900 text-[14px] font-bold text-white">1</span>
            <span>Open this page in <b>Safari</b> and tap the <Share className="mx-0.5 inline h-4 w-4 align-[-2px]" /> <b>Share</b> button.</span></li>
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-ink-900 text-[14px] font-bold text-white">2</span>
            <span>Scroll and tap <SquarePlus className="mx-0.5 inline h-4 w-4 align-[-2px]" /> <b>Add to Home Screen</b>.</span></li>
          <li className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-ink-900 text-[14px] font-bold text-white">3</span>
            <span>Tap <b>Add</b>. FPESA MarketSync opens from your home screen like any app.</span></li>
        </ol>
      </Modal>
    </>
  )
}
