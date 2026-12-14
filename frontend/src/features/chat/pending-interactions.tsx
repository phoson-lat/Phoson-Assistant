import { useEffect, useState } from 'react'
import { HelpCircle, ShieldAlert, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  answerQuestion,
  cancelQuestion,
  decideApproval,
  getPendingInteractions,
  type ApprovalView,
  type QuestionView,
} from '@/lib/api'
import { cn } from '@/lib/utils'

/*
 * Live cards for interactions the agent is waiting on (sudo approvals and
 * questions), polled while a reply runs — the same request/respond cycle as
 * Phoson-Desktop's InteractionCard, over HTTP polling instead of its bridge.
 */

const panelClass = 'rounded-[var(--radius)] border border-[var(--dashboard-accent-border)] bg-[var(--phoson-surface)] p-3'

function ApprovalNotice({ approval, busy, onDecide }: { approval: ApprovalView; busy: boolean; onDecide: (decision: 'approved' | 'rejected') => void }) {
  return (
    <div role="dialog" aria-label="Approval required" className={panelClass}>
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Approval required — run as root?</p>
          <p className="mt-1 font-mono text-[0.8125rem] break-all">{approval.summary}</p>
          {approval.detail && <p className="mt-0.5 text-xs text-muted-foreground">{approval.detail}</p>}
          <p className="mt-1 text-[0.68rem] text-muted-foreground">The agent is waiting for your decision.</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide('rejected')}>
          Reject
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onDecide('approved')}>
          Approve
        </Button>
      </div>
    </div>
  )
}

function QuestionNotice({
  item,
  busy,
  selections,
  others,
  onToggle,
  onOther,
  onSubmit,
  onCancel,
}: {
  item: QuestionView
  busy: boolean
  selections: Record<string, string[]>
  others: Record<string, string>
  onToggle: (questionId: string, multi: boolean, optionId: string) => void
  onOther: (questionId: string, value: string) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const questions = item.payload.questions ?? []
  const answered = (id: string) => ((selections[id]?.length ?? 0) > 0 || Boolean(others[id]?.trim()))
  const allAnswered = questions.length > 0 && questions.every(question => answered(question.id))
  return (
    <div role="dialog" aria-label={item.payload.title || 'Question from the agent'} className={panelClass}>
      <div className="mb-2 flex items-center gap-2 text-xs font-medium">
        <HelpCircle className="size-3.5 text-violet" />
        {item.payload.title || 'Question from the agent'}
      </div>
      <div className="space-y-4">
        {questions.map(question => (
          <fieldset key={question.id}>
            <legend className="text-[0.8125rem] font-medium">{question.question}</legend>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {question.options.map(option => {
                const selected = selections[question.id]?.includes(option.id) ?? false
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => onToggle(question.id, Boolean(question.multi_select), option.id)}
                    className={cn(
                      'rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors',
                      selected ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-foreground' : 'border-[var(--phoson-hairline)] text-muted-foreground dashboard-hover',
                    )}
                  >
                    <span className="font-medium text-foreground">{option.label}</span>
                    {option.description && <span className="block text-[0.68rem]">{option.description}</span>}
                  </button>
                )
              })}
            </div>
            {question.allow_other !== false && (
              <Input
                aria-label={`Other answer for ${question.header}`}
                value={others[question.id] ?? ''}
                onChange={event => onOther(question.id, event.target.value)}
                placeholder="Other (free text)"
                className="mt-2 h-8 text-xs md:text-xs"
              />
            )}
          </fieldset>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          <X className="size-3.5" />
          Cancel
        </Button>
        <Button size="sm" disabled={busy || !allAnswered} onClick={onSubmit}>
          Send answers
        </Button>
      </div>
    </div>
  )
}

export function PendingInteractions({ active }: { active: boolean }) {
  const [approvals, setApprovals] = useState<ApprovalView[]>([])
  const [questions, setQuestions] = useState<QuestionView[]>([])
  const [selections, setSelections] = useState<Record<string, string[]>>({})
  const [others, setOthers] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  const refresh = () => {
    getPendingInteractions()
      .then(data => {
        setApprovals(data.approvals)
        setQuestions(data.questions)
      })
      .catch(() => {})
  }

  useEffect(() => {
    refresh()
    if (!active) return
    const timer = window.setInterval(refresh, 3000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  if (approvals.length === 0 && questions.length === 0) return null

  const decide = (id: number, decision: 'approved' | 'rejected') => {
    setBusy(true)
    void decideApproval(id, decision)
      .then(refresh)
      .catch(refresh)
      .finally(() => setBusy(false))
  }

  const toggle = (questionId: string, multi: boolean, optionId: string) => {
    setSelections(current => {
      const existing = current[questionId] ?? []
      if (multi) return { ...current, [questionId]: existing.includes(optionId) ? existing.filter(id => id !== optionId) : [...existing, optionId] }
      return { ...current, [questionId]: existing.includes(optionId) ? [] : [optionId] }
    })
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-2">
      {approvals.map(approval => (
        <ApprovalNotice key={approval.id} approval={approval} busy={busy} onDecide={decision => decide(approval.id, decision)} />
      ))}
      {questions.map(item => (
        <QuestionNotice
          key={item.id}
          item={item}
          busy={busy}
          selections={selections}
          others={others}
          onToggle={toggle}
          onOther={(questionId, value) => setOthers(current => ({ ...current, [questionId]: value }))}
          onSubmit={() => {
            setBusy(true)
            void answerQuestion(item.id, selections, others)
              .then(refresh)
              .catch(refresh)
              .finally(() => setBusy(false))
          }}
          onCancel={() => {
            setBusy(true)
            void cancelQuestion(item.id)
              .then(refresh)
              .catch(refresh)
              .finally(() => setBusy(false))
          }}
        />
      ))}
    </div>
  )
}
