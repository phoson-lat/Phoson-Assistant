import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, HelpCircle, Loader2, X } from 'lucide-react'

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
 * questions), rendered inside the thread where the run paused — the
 * request/respond cycle of phoson-cli's confirmation service, with the
 * anatomy of beUI's ToolApproval: tool name in mono, expandable parameter
 * details, Allow once / Deny, and a settled result that stays in place.
 * Settled cards loaded from history render through the same components.
 */

const panelClass = 'rounded-[var(--radius)] border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] p-3'

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

function formatRemaining(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

type ApprovalPhase = 'pending' | 'submitting' | 'approved' | 'rejected'

function toolNameOf(approval: ApprovalView) {
  if (approval.detail?.startsWith('bash')) return 'bash'
  if (approval.detail?.startsWith('sandbox_exec')) return 'sandbox_exec'
  return approval.kind
}

export function ApprovalNotice({
  approval,
  settled,
  onDecide,
}: {
  approval: ApprovalView
  settled: 'approved' | 'rejected' | null
  onDecide: (decision: 'approved' | 'rejected') => Promise<void>
}) {
  const [phase, setPhase] = useState<ApprovalPhase>(settled ?? 'pending')
  const [detailsOpen, setDetailsOpen] = useState(true)
  const now = useNow(phase === 'pending')
  const remainingMs = new Date(approval.expires_at).getTime() - now
  const tool = toolNameOf(approval)

  const decide = (decision: 'approved' | 'rejected') => {
    setPhase('submitting')
    void onDecide(decision)
      .then(() => setPhase(decision))
      .catch(() => setPhase('pending'))
  }

  if (phase === 'approved' || phase === 'rejected') {
    return (
      <div role="status" aria-label="Approval decision" className={panelClass}>
        <div className="flex items-center gap-2 text-xs" data-phase={phase}>
          {phase === 'approved' ? <Check className="size-3.5 shrink-0 text-success" /> : <X className="size-3.5 shrink-0 text-danger" />}
          <span className="font-medium">{phase === 'approved' ? 'Approved' : 'Denied'}</span>
          <span className="font-mono text-[0.68rem] text-muted-foreground">{tool}</span>
          <span className="text-muted-foreground">
            {phase === 'approved' ? 'Ran as root in the sandbox.' : 'The agent was told the command was declined.'}
          </span>
        </div>
      </div>
    )
  }

  const submitting = phase === 'submitting'
  return (
    <div role="dialog" aria-label="Approval required" className={panelClass}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Allow this tool to run as root?</p>
          <p className="mt-0.5 font-mono text-[0.68rem] text-muted-foreground">{tool} · sudo</p>
        </div>
        <span data-slot="badge" className={cn('shrink-0 py-0.5', remainingMs < 15_000 ? 'text-danger' : 'text-warning')}>
          {submitting ? 'Approving…' : `Pending · ${formatRemaining(remainingMs)}`}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">The agent is waiting for your decision before it runs as root in the sandbox.</p>

      <button
        type="button"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen(value => !value)}
        className="mt-2 inline-flex items-center gap-1 text-[0.68rem] text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={cn('size-3.5 transition-transform', detailsOpen && 'rotate-180')} />
        {detailsOpen ? 'Hide details' : 'View details'}
      </button>
      {detailsOpen && (
        <div className="mt-1.5 rounded-lg bg-[var(--phoson-surface-2)] px-3 py-2">
          <div className="text-[0.68rem] tracking-wide text-muted-foreground uppercase">Command</div>
          <pre className="mt-1 font-mono text-[0.72rem] break-all whitespace-pre-wrap text-foreground/90">{approval.summary}</pre>
          {approval.detail && <p className="mt-1.5 text-[0.68rem] text-muted-foreground">{approval.detail}</p>}
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={submitting} onClick={() => decide('rejected')}>
          Deny
        </Button>
        <Button size="sm" disabled={submitting} onClick={() => decide('approved')}>
          {submitting && <Loader2 className="size-3.5 animate-spin" />}
          Allow once
        </Button>
      </div>
    </div>
  )
}

export function QuestionNotice({
  item,
  busy,
  selections,
  others,
  onToggle,
  onOther,
  onSubmit,
  onCancel,
  settledStatus = null,
}: {
  item: QuestionView
  busy: boolean
  selections: Record<string, string[]>
  others: Record<string, string>
  onToggle: (questionId: string, multi: boolean, optionId: string) => void
  onOther: (questionId: string, value: string) => void
  onSubmit: () => Promise<void>
  onCancel: () => Promise<void>
  settledStatus?: 'answered' | 'cancelled' | null
}) {
  const questions = item.payload.questions ?? []
  const [step, setStep] = useState(0)
  const [phase, setPhase] = useState<'pending' | 'submitting' | 'answered' | 'cancelled'>(settledStatus ?? 'pending')
  const question = questions[Math.min(step, Math.max(0, questions.length - 1))]
  const answered = (id: string) => ((selections[id]?.length ?? 0) > 0 || Boolean(others[id]?.trim()))
  const currentAnswered = question ? answered(question.id) : false
  const last = step >= questions.length - 1

  if (phase === 'answered' || phase === 'cancelled') {
    return (
      <div role="status" aria-label="Question answered" className={panelClass}>
        <div className="flex items-center gap-2 text-xs" data-phase={phase}>
          {phase === 'answered' ? <Check className="size-3.5 shrink-0 text-success" /> : <X className="size-3.5 shrink-0 text-danger" />}
          <span className="font-medium">{phase === 'answered' ? 'Answers sent' : 'Question cancelled'}</span>
          <span className="text-muted-foreground">{phase === 'answered' ? 'The agent received your answers.' : 'The agent was told you skipped.'}</span>
        </div>
      </div>
    )
  }

  if (!question) return null
  const submitting = phase === 'submitting'

  const submit = () => {
    setPhase('submitting')
    void onSubmit()
      .then(() => setPhase('answered'))
      .catch(() => setPhase('pending'))
  }
  const cancel = () => {
    setPhase('submitting')
    void onCancel()
      .then(() => setPhase('cancelled'))
      .catch(() => setPhase('pending'))
  }

  return (
    <div role="dialog" aria-label={item.payload.title || 'Question from the agent'} className={panelClass}>
      <div className="mb-2 flex items-center gap-2 text-xs font-medium">
        <HelpCircle className="size-3.5 text-violet" />
        <span>{item.payload.title || 'Question from the agent'}</span>
        <span className="ml-auto text-muted-foreground">
          {step + 1} of {questions.length}
        </span>
      </div>
      <div className="mb-3 flex gap-1" aria-hidden>
        {questions.map((entry, index) => (
          <span key={entry.id} className={cn('h-1 flex-1 rounded-full', index <= step ? 'bg-violet' : 'bg-[var(--phoson-hairline)]')} />
        ))}
      </div>
      <fieldset>
        <legend className="text-[0.8125rem] font-medium">{question.question}</legend>
        <div className="mt-2 flex flex-col gap-1.5">
          {question.options.map(option => {
            const selected = selections[question.id]?.includes(option.id) ?? false
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                disabled={busy || submitting}
                onClick={() => onToggle(question.id, Boolean(question.multi_select), option.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-xs transition-colors',
                  selected ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)]' : 'border-[var(--phoson-hairline)] dashboard-hover',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'grid size-4 shrink-0 place-items-center border',
                    question.multi_select ? 'rounded-[4px]' : 'rounded-full',
                    selected ? 'border-violet bg-violet text-white' : 'border-[var(--phoson-hairline)] text-transparent',
                  )}
                >
                  <Check className="size-3" />
                </span>
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{option.label}</span>
                  {option.description && <span className="block text-[0.68rem] text-muted-foreground">{option.description}</span>}
                </span>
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
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={busy || submitting} onClick={cancel}>
          Cancel
        </Button>
        {step > 0 && (
          <Button variant="outline" size="sm" disabled={busy || submitting} onClick={() => setStep(value => Math.max(0, value - 1))}>
            <ChevronLeft className="size-3.5" />
            Back
          </Button>
        )}
        {last ? (
          <Button size="sm" disabled={busy || submitting || !currentAnswered} onClick={submit}>
            {submitting && <Loader2 className="size-3.5 animate-spin" />}
            Send answers
          </Button>
        ) : (
          <Button size="sm" disabled={busy || submitting || !currentAnswered} onClick={() => setStep(value => Math.min(questions.length - 1, value + 1))}>
            Next
            <ChevronRight className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  )
}

export function PendingInteractions({ active }: { active: boolean }) {
  const [approvals, setApprovals] = useState<ApprovalView[]>([])
  const [questions, setQuestions] = useState<QuestionView[]>([])
  const [settledApprovals, setSettledApprovals] = useState<Record<number, ApprovalView>>({})
  const [settledQuestions, setSettledQuestions] = useState<Record<number, QuestionView>>({})
  const [selections, setSelections] = useState<Record<string, string[]>>({})
  const [others, setOthers] = useState<Record<string, string>>({})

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

  if (approvals.length === 0 && questions.length === 0 && Object.keys(settledApprovals).length === 0 && Object.keys(settledQuestions).length === 0) return null

  const decide = async (approval: ApprovalView, decision: 'approved' | 'rejected') => {
    const saved = await decideApproval(approval.id, decision)
    setSettledApprovals(current => ({ ...current, [approval.id]: saved }))
    refresh()
  }

  const toggle = (questionId: string, multi: boolean, optionId: string) => {
    setSelections(current => {
      const existing = current[questionId] ?? []
      if (multi) return { ...current, [questionId]: existing.includes(optionId) ? existing.filter(id => id !== optionId) : [...existing, optionId] }
      return { ...current, [questionId]: existing.includes(optionId) ? [] : [optionId] }
    })
  }

  const pendingApprovalIds = new Set(approvals.map(item => item.id))
  const pendingQuestionIds = new Set(questions.map(item => item.id))

  return (
    <div className="flex flex-col gap-2">
      {approvals.map(approval => (
        <ApprovalNotice key={approval.id} approval={approval} settled={null} onDecide={decision => decide(approval, decision)} />
      ))}
      {Object.values(settledApprovals)
        .filter(item => !pendingApprovalIds.has(item.id))
        .map(approval => (
          <ApprovalNotice key={`settled-${approval.id}`} approval={approval} settled={approval.status === 'approved' ? 'approved' : 'rejected'} onDecide={async () => {}} />
        ))}
      {questions.map(item => (
        <QuestionNotice
          key={item.id}
          item={item}
          busy={false}
          selections={selections}
          others={others}
          onToggle={toggle}
          onOther={(questionId, value) => setOthers(current => ({ ...current, [questionId]: value }))}
          onSubmit={async () => {
            const saved = await answerQuestion(item.id, selections, others)
            setSettledQuestions(current => ({ ...current, [item.id]: saved }))
            refresh()
          }}
          onCancel={async () => {
            const saved = await cancelQuestion(item.id)
            setSettledQuestions(current => ({ ...current, [item.id]: saved }))
            refresh()
          }}
        />
      ))}
      {Object.values(settledQuestions)
        .filter(item => !pendingQuestionIds.has(item.id))
        .map(item => (
          <QuestionNotice
            key={`settled-q-${item.id}`}
            item={item}
            busy={false}
            selections={{}}
            others={{}}
            onToggle={() => {}}
            onOther={() => {}}
            onSubmit={async () => {}}
            onCancel={async () => {}}
            settledStatus={item.status === 'cancelled' ? 'cancelled' : 'answered'}
          />
        ))}
    </div>
  )
}
