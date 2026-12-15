import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { FilePen, FileSignature, FileText, FileUp, Pencil, Send, Trash2 } from 'lucide-react'
import { del, errorMessage, fetchBlob, get } from '../lib/api'
import type { Lease, LeaseTemplate } from '../lib/types'
import { date } from '../lib/format'
import { Button, Card, Confirm, Empty, ErrorBox, Loading, PageHeader, Tabs } from '../components/ui'
import { LeaseRow, SendLeaseModal, TemplateModal, kb } from '../components/leases'

type View = 'awaiting' | 'signed' | 'all' | 'agreements'

export function LeasesPage() {
  const qc = useQueryClient()
  const [view, setView] = useState<View>('awaiting')
  const [send, setSend] = useState(false)
  const [editor, setEditor] = useState<{ kind: 'text' | 'pdf'; template?: LeaseTemplate | null } | null>(null)
  const [remove, setRemove] = useState<LeaseTemplate | null>(null)

  const leases = useQuery({
    queryKey: ['leases', view],
    queryFn: () => get<{ rows: Lease[] }>('/api/leases', { status: view === 'signed' ? 'signed' : undefined }),
    enabled: view !== 'agreements',
  })
  const templates = useQuery({ queryKey: ['lease-templates'], queryFn: () => get<LeaseTemplate[]>('/api/leases/templates') })
  const drop = useMutation({
    mutationFn: (id: string) => del(`/api/leases/templates/${id}`),
    onSuccess: () => { toast.success('Agreement removed'); setRemove(null); qc.invalidateQueries({ queryKey: ['lease-templates'] }) },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['leases'] })

  const rows = (leases.data?.rows ?? []).filter((l) => view === 'awaiting' ? l.status === 'sent' || l.status === 'viewed' : true)
  const openPdf = async (t: LeaseTemplate) => {
    try { const { blob } = await fetchBlob(`/api/leases/templates/${t.id}/file`); window.open(URL.createObjectURL(blob), '_blank', 'noopener') }
    catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <div>
      <PageHeader title="Leases" subtitle="Send lease agreements to tenants’ phones. Signed copies are saved on each tenant’s record."
        actions={<Button icon={<Send className="h-4 w-4" />} onClick={() => setSend(true)}>Send a lease</Button>} />
      <div className="mb-4">
        <Tabs value={view} onChange={setView} items={[
          { value: 'awaiting', label: 'Awaiting signature' }, { value: 'signed', label: 'Signed' }, { value: 'all', label: 'All sent' },
          { value: 'agreements', label: `Your agreements${templates.data ? ` (${templates.data.length})` : ''}` },
        ]} />
      </div>

      {view === 'agreements' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button icon={<FilePen className="h-4 w-4" />} onClick={() => setEditor({ kind: 'text' })}>Write an agreement</Button>
            <Button variant="secondary" icon={<FileUp className="h-4 w-4" />} onClick={() => setEditor({ kind: 'pdf' })}>Upload your PDF</Button>
          </div>
          {templates.isLoading ? <Loading /> : !templates.data?.length ? (
            <Card><Empty icon={<FileText className="h-5 w-5" />} title="No agreements saved yet"
              text="Leases go out on the FPESA standard agreement until you write your own or upload the PDF you already use." /></Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {templates.data.map((t) => (
                <div key={t.id} className="card flex items-start justify-between gap-3 p-5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2"><FileSignature className="h-4 w-4 shrink-0 text-gold-600" /><span className="truncate font-bold">{t.name}</span></div>
                    <div className="mt-1 text-[12.5px] text-ink-500">{t.kind === 'pdf' ? `Your PDF · ${t.file_name} · ${kb(t.file_size)}` : 'Written in FPESA MarketSync, filled in per tenant'} · updated {date(t.updated_at)}</div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {t.kind === 'pdf' && <button title="Open PDF" onClick={() => openPdf(t)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900"><FileText className="h-4 w-4" /></button>}
                    <button title="Edit" onClick={() => setEditor({ kind: t.kind, template: t })} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-ink-900"><Pencil className="h-4 w-4" /></button>
                    <button title="Remove" onClick={() => setRemove(t)} className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-bad-600"><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : leases.isLoading ? <Loading /> : (leases.isError && !leases.data) ? <ErrorBox message="Could not load leases." onRetry={() => leases.refetch()} /> : rows.length === 0 ? (
        <Card><Empty icon={<FileSignature className="h-5 w-5" />}
          title={view === 'awaiting' ? 'No leases waiting for a signature' : view === 'signed' ? 'No signed leases yet' : 'No leases sent yet'}
          text="Send a lease and the tenant signs it on their phone."
          action={<Button icon={<Send className="h-4 w-4" />} onClick={() => setSend(true)}>Send a lease</Button>} /></Card>
      ) : (
        <div className="card divide-y divide-ink-100 p-0">
          {rows.map((l) => <LeaseRow key={l.id} lease={l} showTenant onChanged={refresh} />)}
        </div>
      )}

      <SendLeaseModal open={send} onClose={() => setSend(false)} />
      <TemplateModal open={!!editor} onClose={() => setEditor(null)} kind={editor?.kind ?? 'text'} template={editor?.template} />
      <Confirm open={!!remove} onClose={() => setRemove(null)} onConfirm={() => remove && drop.mutate(remove.id)} loading={drop.isPending} danger confirmLabel="Remove"
        title="Remove this agreement?" text="You will no longer be able to send it. Leases already sent with it keep their document." />
    </div>
  )
}
