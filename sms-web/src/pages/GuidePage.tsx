import { Link } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowRight, Check, Mail } from 'lucide-react'
import { errorMessage, get, post } from '../lib/api'
import type { GuideStep } from '../lib/types'
import { Button, ErrorBox, Loading, PageHeader } from '../components/ui'

/** The guide from the welcome email, with a way into each page. */
export function GuidePage() {
  const q = useQuery({ queryKey: ['guide'], queryFn: () => get<GuideStep[]>('/api/meta/guide'), staleTime: 3600_000 })
  const send = useMutation({
    mutationFn: () => post<{ sentTo: string }>('/api/agents/guide/email'),
    onSuccess: (r) => toast.success(`Guide sent to ${r.sentTo}`),
    onError: (e) => toast.error(errorMessage(e)),
  })
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBox message="Could not load the guide." onRetry={() => q.refetch()} />
  return (
    <div>
      <PageHeader title="Help" subtitle="How to use FPESA MarketSync, from your first property to the landlord’s statement."
        actions={<Button variant="secondary" icon={<Mail className="h-4 w-4" />} loading={send.isPending} onClick={() => send.mutate()}>Email me this guide</Button>} />
      <div className="grid gap-6 xl:grid-cols-[240px_minmax(0,1fr)]">
        <nav className="hidden xl:block" aria-label="Guide steps">
          <ol className="sticky top-9 space-y-0.5">
            {q.data.map((s, i) => (
              <li key={s.id}><a href={`#${s.id}`} className="flex gap-2.5 rounded-lg px-2.5 py-1.5 text-[13.5px] text-ink-600 hover:bg-white hover:text-ink-900"><span className="num w-5 shrink-0 text-right text-ink-400">{i + 1}</span>{s.title}</a></li>
            ))}
          </ol>
        </nav>
        <div className="space-y-4">
          {q.data.map((s, i) => (
            <section key={s.id} id={s.id} className="card scroll-mt-20 p-5 sm:p-6">
              <div className="flex gap-4">
                <span className="num flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[13.5px] font-bold text-white">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[17px] font-bold text-ink-900">{s.title}</h2>
                  <p className="mt-1 max-w-[70ch] text-[14.5px] leading-relaxed text-ink-600">{s.text}</p>
                  <ul className="mt-3 max-w-[70ch] space-y-2">
                    {s.points.map((p) => <li key={p} className="flex gap-2.5 text-[14px] leading-relaxed text-ink-800"><Check className="mt-1 h-3.5 w-3.5 shrink-0 text-gold-600" />{p}</li>)}
                  </ul>
                  <Link to={s.link.to} className="mt-4 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-900 underline decoration-gold-400 decoration-2 underline-offset-4">{s.link.label}<ArrowRight className="h-3.5 w-3.5" /></Link>
                </div>
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
