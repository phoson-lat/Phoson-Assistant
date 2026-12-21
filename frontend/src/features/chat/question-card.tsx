import { useState } from 'react'
import { Check, Loader2, MessageCircleQuestion, SkipForward } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ApiError, answerQuestions, decideApproval } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { ApprovalAsk } from './reply-parts'
import { parseArgs } from './tool-labels'

/*
 * Questions an agent asks with ask_user. The run waits until the user answers or skips;
 * the answers become the call's result when it resumes.
 */

type Option = { id: string; label: string; description?: string }
type Question = { id: string; header: string; question: string; options: Option[]; multi_select: boolean; allow_other: boolean }
type Answer = { selected: string[]; other: string }

function questionsOf(approval: ApprovalAsk): { title: string; questions: Question[] } | null {
  const args = parseArgs(approval.args, approval.argsTruncated)
  if (!args || !Array.isArray(args.questions)) return null
  return { title: typeof args.title === 'string' ? args.title : '', questions: args.questions as Question[] }
}

// The agent picks the ids, so one may be "constructor": only own properties are answers.
const answerIn = (answers: Record<string, Answer>, id: string): Answer => (Object.hasOwn(answers, id) ? answers[id] : { selected: [], other: '' })

export function QuestionCard({ approval }: { approval: ApprovalAsk }) {
  const asked = questionsOf(approval)
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const [busy, setBusy] = useState<'answer' | 'skip' | null>(null)
  const [error, setError] = useState('')
  // Shown at once; the stream's decision event confirms it.
  const [decided, setDecided] = useState<'answered' | 'rejected' | null>(null)
  const status = approval.status === 'pending' ? (decided ?? 'pending') : approval.status
  const pending = status === 'pending'

  const answerOf = (id: string) => answerIn(answers, id)
  const choose = (question: Question, optionId: string) =>
    setAnswers(current => {
      const answer = answerIn(current, question.id)
      const on = answer.selected.includes(optionId)
      const selected = question.multi_select ? (on ? answer.selected.filter(id => id !== optionId) : [...answer.selected, optionId]) : on ? [] : [optionId]
      return { ...current, [question.id]: { ...answer, selected } }
    })
  const write = (question: Question, other: string) => setAnswers(current => ({ ...current, [question.id]: { ...answerIn(current, question.id), other } }))
  const answeredAny = Object.values(answers).some(answer => answer.selected.length > 0 || answer.other.trim())

  async function send(kind: 'answer' | 'skip') {
    setBusy(kind)
    setError('')
    try {
      if (kind === 'answer') {
        const chosen = Object.fromEntries(
          Object.entries(answers)
            .filter(([, answer]) => answer.selected.length > 0 || answer.other.trim())
            .map(([id, answer]) => [id, { selected: answer.selected, other: answer.other.trim() }]),
        )
        await answerQuestions(approval.id, chosen)
        setDecided('answered')
      } else {
        await decideApproval(approval.id, 'reject')
        setDecided('rejected')
      }
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 409
          ? 'These questions were already answered, or the run was stopped.'
          : failure instanceof Error
            ? failure.message
            : 'Could not send your answers.',
      )
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      role="group"
      aria-label="Questions from the agent"
      className={cn('my-2 rounded-[var(--radius)] border bg-[var(--phoson-surface)] p-3', pending ? 'border-violet/40' : 'border-[var(--phoson-hairline)]')}
    >
      <div className="flex items-start gap-2.5">
        <MessageCircleQuestion className={cn('mt-0.5 size-4 shrink-0', pending ? 'text-violet' : 'text-muted-foreground')} />
        <p className="text-sm font-medium">{asked?.title || (pending ? 'The agent has a question for you' : 'Questions from the agent')}</p>
      </div>
      {!asked ? (
        <p className="mt-2 text-xs text-muted-foreground">The questions could not be shown. Skip them, or stop the reply.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-4">
          {asked.questions.map(question => {
            const answer = answerOf(question.id)
            return (
              <fieldset key={question.id} disabled={!pending || busy !== null} className="min-w-0">
                <legend className="text-[0.8125rem]">
                  <span className="mr-1.5 text-xs font-medium text-muted-foreground">{question.header}</span>
                  {question.question}
                </legend>
                <div role={question.multi_select ? 'group' : 'radiogroup'} aria-label={question.question} className="mt-2 flex flex-col gap-1.5">
                  {question.options.map(option => {
                    const on = answer.selected.includes(option.id)
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role={question.multi_select ? 'checkbox' : 'radio'}
                        aria-checked={on}
                        onClick={() => choose(question, option.id)}
                        className={cn(
                          'flex w-full flex-col items-start rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-default',
                          on ? 'border-violet bg-[var(--dashboard-active)]' : 'border-[var(--phoson-hairline)] dashboard-hover',
                        )}
                      >
                        <span className="font-medium">{option.label}</span>
                        {option.description && <span className="text-muted-foreground">{option.description}</span>}
                      </button>
                    )
                  })}
                  {question.allow_other && pending && (
                    <input
                      value={answer.other}
                      onChange={event => write(question, event.target.value)}
                      maxLength={2000}
                      placeholder="Something else…"
                      aria-label={`Other answer to: ${question.question}`}
                      className="h-8 rounded-md border border-[var(--phoson-hairline)] bg-transparent px-2.5 text-xs outline-none focus-visible:border-violet"
                    />
                  )}
                </div>
              </fieldset>
            )
          })}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto text-xs text-danger">
            {error}
          </p>
        )}
        {pending ? (
          <>
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void send('skip')}>
              {busy === 'skip' ? <Loader2 className="animate-spin" /> : <SkipForward />}
              Skip
            </Button>
            <Button size="sm" disabled={busy !== null || !answeredAny} onClick={() => void send('answer')}>
              {busy === 'answer' ? <Loader2 className="animate-spin" /> : <Check />}
              Send answers
            </Button>
          </>
        ) : (
          <p role="status" className={cn('flex items-center gap-1.5 text-xs', status === 'answered' ? 'text-success' : 'text-muted-foreground')}>
            {status === 'answered' ? <Check className="size-3.5" /> : <SkipForward className="size-3.5" />}
            {status === 'answered' ? 'You answered' : 'You skipped these questions'}
          </p>
        )}
      </div>
    </div>
  )
}
