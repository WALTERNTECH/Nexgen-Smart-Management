import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { api, errorMessage } from '../lib/api'
import { useProfile } from '../lib/queries'
import { Button, Input } from './ui'

/** The name tenants see at the start of every text. Saved once, used by every reminder after that. */
export function ReminderName() {
  const qc = useQueryClient()
  const agent = useProfile().data?.agent
  const saved = (agent?.reminder_name || agent?.business_name || '').slice(0, 25).trim()
  const [name, setName] = useState('')
  useEffect(() => { setName(saved) }, [saved])
  const save = useMutation({
    mutationFn: () => api.patch('/api/agents/profile', { reminder_name: name.trim() || null }),
    onSuccess: () => { toast.success('Saved'); qc.invalidateQueries({ queryKey: ['profile'] }); qc.invalidateQueries({ queryKey: ['reminder-preview'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }} noValidate>
      <label className="label" htmlFor="reminder-name">Name on your reminders</label>
      <div className="flex gap-2">
        <Input id="reminder-name" value={name} maxLength={25} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" loading={save.isPending} disabled={!agent || name.trim() === saved}>Save</Button>
      </div>
      <p className="mt-3 rounded-lg bg-paper px-3.5 py-3 text-[14px] leading-relaxed text-ink-800"><b>{name.trim() || saved || 'Your agency'}:</b> Dear Amina, your rent for A12 is due on 5 January.</p>
    </form>
  )
}
