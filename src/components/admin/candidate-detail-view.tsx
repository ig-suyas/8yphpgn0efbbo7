// Candidate detail page body. Presentational: takes CandidateDetail; interactive pieces come from
// ./detail-actions (live or preview mode via AdminActionsProvider).
import { ArrowLeft, ChevronDown, Flag, Info, ShieldQuestion } from "lucide-react";
import Link from "next/link";
import {
  decisionLabel,
  difficultyText,
  FLAG_LABELS,
  formatAnswerTime,
  formatDateTime,
  formatDuration,
  formatMs,
  formatPercent,
  formatTime,
  highlightSegments,
  initials,
  LEVEL_LABELS,
  NOTE_KIND_LABELS,
  QUALITY_LABELS,
  SIGNAL_LABELS,
  SOURCE_LABELS,
} from "@/lib/admin/format";
import type { CandidateDetail, CriterionDetail, QuestionDetail, TranscriptItem } from "@/lib/admin/types";
import { DeleteCandidateData, DeleteInterview, ExportCandidate, OverrideForm, PrintButton, RetryScoring } from "./detail-actions";
import { Chip, Eyebrow, focusRing, InitialsAvatar, Meta, ReportBadge, SampleChip, SectionHeading, StatusBadge } from "./primitives";

export function CandidateDetailView({ d, backHref = "/admin/candidates" }: { d: CandidateDetail; backHref?: string }) {
  const overridden = d.overrides.length > 0 && d.overall.original !== d.overall.current;
  return (
    <article className="space-y-12">
      <header className="space-y-8">
        <Link href={backHref} className={`no-print inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm text-ink-soft hover:text-ink ${focusRing}`}>
          <ArrowLeft aria-hidden size={16} /> Candidates
        </Link>
        <div className="flex flex-wrap items-start gap-5">
          <InitialsAvatar initials={initials(d.name, d.email)} size="lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-3xl font-medium tracking-tight text-ink sm:text-4xl">{d.name}</h1>
              <StatusBadge status={d.status} />
              {d.isDemo ? <SampleChip /> : null}
            </div>
            <p className="break-all text-base text-ink-soft">{d.email}</p>
            <p className="text-sm text-ink">
              {d.trackTitle} <span className="text-ink-soft">· {LEVEL_LABELS[d.level]}</span>
              {d.status !== "completed" ? <span className="text-ink-soft"> · {d.progress.text}</span> : null}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PrintButton />
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-5 border-y border-line py-5 sm:grid-cols-3 lg:grid-cols-5">
          <Meta label="Consent">{formatDateTime(d.consentAt)}</Meta>
          <Meta label="Started">{formatDateTime(d.startedAt)}</Meta>
          <Meta label="Finished">{d.finishedAt ? formatDateTime(d.finishedAt) : "Not finished"}</Meta>
          <Meta label="Duration">{formatDuration(d.durationMs)}</Meta>
          <Meta label="Models">{d.models.length ? d.models.join(", ") : "–"}</Meta>
        </dl>
        {d.prompts.length ? (
          <p className="text-xs leading-5 text-ink-soft">
            Prompt versions:{" "}
            {d.prompts.map((p, i) => (
              <span key={`${p.version}:${p.hash}`}>
                {i > 0 ? ", " : ""}
                <span className="text-ink">{p.version}</span> <code className="break-all font-mono text-xs">{p.hash.slice(0, 12)}</code>
              </span>
            ))}
          </p>
        ) : null}
      </header>

      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-14">
        <div className="order-2 min-w-0 space-y-14 lg:order-1">
          <section aria-labelledby="basis-h" className="space-y-6">
            <SectionHeading id="basis-h" title="Score basis" aside={`${d.questions.length} question${d.questions.length === 1 ? "" : "s"}`} />
            {d.questions.length === 0 ? (
              <p className="text-sm text-ink-soft">The candidate did not reach the scored questions.</p>
            ) : (
              <ol className="space-y-10">
                {d.questions.map((q) => (
                  <QuestionBlock key={q.id} q={q} interviewId={d.id} />
                ))}
              </ol>
            )}
          </section>

          {d.overrides.length ? (
            <section aria-labelledby="ov-h" className="space-y-4 print-avoid">
              <SectionHeading id="ov-h" title="Override history" aside="Originals are never changed" />
              <ul className="divide-y divide-line">
                {d.overrides.map((o) => (
                  <li key={o.id} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
                    <div className="min-w-0">
                      <p className="text-sm text-ink">
                        Q{o.questionNumber ?? "?"} · {o.criterion}: <span className="tnum text-ink-soft line-through decoration-stone">{o.originalScore}</span>{" "}
                        <span className="tnum font-medium">→ {o.newScore}</span>
                      </p>
                      <p className="mt-0.5 text-sm text-ink-soft">&ldquo;{o.reason}&rdquo;</p>
                    </div>
                    <p className="tnum text-xs text-ink-soft sm:text-right">
                      {o.by}
                      <br />
                      {formatDateTime(o.at)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-labelledby="flags-h" className="space-y-4 print-avoid">
            <SectionHeading id="flags-h" title="AI flags" aside="Shown apart from scores. They never change them." />
            {d.flags.length === 0 ? (
              <p className="text-sm text-ink-soft">No flags from the scorer.</p>
            ) : (
              <ul className="divide-y divide-line">
                {d.flags.map((f, i) => (
                  <li key={i} className="flex gap-3 py-3">
                    <Flag aria-hidden size={16} className="mt-0.5 shrink-0 text-ink-soft" />
                    <div className="min-w-0 text-sm">
                      <p className="text-ink">
                        <span className="font-medium">Q{f.questionNumber}</span> · {FLAG_LABELS[f.type] ?? f.type}
                      </p>
                      {f.evidence ? <p className="mt-1 border-l-2 border-line pl-3 text-ink-soft">&ldquo;{f.evidence}&rdquo;</p> : null}
                      {f.note ? <p className="mt-1 text-ink-soft">{f.note}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="sig-h" className="space-y-4 print-avoid">
            <SectionHeading id="sig-h" title="Integrity signals" />
            <p className="flex items-start gap-2 rounded-md bg-stone-wash px-4 py-3 text-sm text-ink">
              <ShieldQuestion aria-hidden size={16} className="mt-0.5 shrink-0 text-ink-soft" />
              Signals, not proof. They never change scores. All values are reported by the candidate&rsquo;s browser.
            </p>
            {d.integrity.length === 0 ? (
              <p className="text-sm text-ink-soft">No signals recorded.</p>
            ) : (
              <>
                <ul className="divide-y divide-line border-y border-line sm:hidden" aria-label="Integrity signals">
                  {d.integrity.map((s, i) => (
                    <li key={`${s.turnId}-${i}-m`} className="space-y-1 py-3 text-sm">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-ink">
                          <span className="tnum">{s.questionNumber ? `Q${s.questionNumber}` : "Intro"}</span> · {SIGNAL_LABELS[s.type] ?? s.type}
                        </span>
                        <span className="tnum shrink-0 text-xs text-ink-soft">{formatTime(s.at)}</span>
                      </div>
                      <p className="text-xs leading-5 text-ink-soft">{s.description}</p>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
                        <Severity level={s.severity} />
                        {s.counts ? (
                          <span className="tnum">
                            {s.counts.focusLost} focus · {s.counts.pastes} paste · {s.counts.pastedChars} chars
                          </span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full min-w-[34rem] text-sm">
                  <caption className="sr-only">Integrity signals</caption>
                  <thead className="border-b border-line text-left text-xs text-ink-soft">
                    <tr>
                      <th scope="col" className="py-2 pr-3 font-medium">Question</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Signal</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Severity</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Counts</th>
                      <th scope="col" className="py-2 font-medium">Time (UTC)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.integrity.map((s, i) => (
                      <tr key={`${s.turnId}-${i}`} className="align-top">
                        <td className="tnum py-3 pr-3 text-ink">{s.questionNumber ? `Q${s.questionNumber}` : "Intro"}</td>
                        <td className="py-3 pr-3">
                          <p className="text-ink">{SIGNAL_LABELS[s.type] ?? s.type}</p>
                          <p className="mt-0.5 text-xs leading-5 text-ink-soft">{s.description}</p>
                        </td>
                        <td className="py-3 pr-3">
                          <Severity level={s.severity} />
                        </td>
                        <td className="tnum py-3 pr-3 text-xs text-ink-soft">
                          {s.counts ? `${s.counts.focusLost} focus · ${s.counts.pastes} paste · ${s.counts.pastedChars} chars` : "–"}
                        </td>
                        <td className="tnum py-3 text-xs text-ink-soft">{formatTime(s.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </section>

          <section aria-labelledby="conv-h" className="space-y-4 print-avoid">
            <SectionHeading id="conv-h" title="Interviewer notes" aside="Advisory" />
            <p className="flex items-start gap-2 rounded-md bg-stone-wash px-4 py-3 text-sm text-ink">
              <Info aria-hidden size={16} className="mt-0.5 shrink-0 text-ink-soft" />
              How the interviewer adapted the conversation. Advisory only: these notes never change scores.
            </p>
            <dl className="grid gap-5 sm:grid-cols-2">
              <Meta label="Follow-up difficulty">{difficultyText(d.conversation.difficulty)}</Meta>
              <Meta label="Reply speed (first sentence ready)">
                {d.conversation.latency ? (
                  <span className="tnum">
                    {formatMs(d.conversation.latency.firstSentenceP50)} typical · {formatMs(d.conversation.latency.firstSentenceP90)} slowest 10%
                    {d.conversation.latency.endToReplyStartP50 !== null
                      ? ` (end of speech to first sound ${formatMs(d.conversation.latency.endToReplyStartP50)} · ${formatMs(d.conversation.latency.endToReplyStartP90)})`
                      : ""}
                  </span>
                ) : (
                  "–"
                )}
              </Meta>
            </dl>
            {d.conversation.notes.length ? (
              <ul className="divide-y divide-line border-y border-line text-sm" aria-label="Interviewer notes">
                {d.conversation.notes.map((n, i) => (
                  <li key={i} className="grid gap-1 py-3 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-6">
                    <span className="tnum text-ink-soft">
                      {n.questionNumber ? `Q${n.questionNumber}` : "Intro"} · {NOTE_KIND_LABELS[n.kind] ?? n.kind}
                    </span>
                    <span className="text-ink">{n.note}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-soft">No adaptations recorded.</p>
            )}
          </section>

          <section aria-labelledby="tr-h" className="print-break space-y-4">
            <SectionHeading id="tr-h" title="Transcript" aside="Evidence quotes are highlighted; each interviewer turn says why it was asked" />
            <ol className="space-y-5">
              {d.transcript.map((t) => (
                <TurnRow key={t.id} t={t} name={d.name} />
              ))}
            </ol>
          </section>

          <section aria-labelledby="prof-h" className="space-y-5 print-avoid">
            <SectionHeading id="prof-h" title="Candidate profile" aside="Hidden from the candidate" />
            {d.profile ? (
              <dl className="grid gap-5 sm:grid-cols-2">
                <Meta label="Summary">{d.profile.summary || "–"}</Meta>
                <Meta label="Experience">{d.profile.yearsExperience === null ? "Not stated" : `${d.profile.yearsExperience} years`}</Meta>
                <Meta label="Stack">
                  <span className="mt-1 flex flex-wrap gap-1.5">
                    {d.profile.stack.length ? d.profile.stack.map((s) => <Chip key={s}>{s}</Chip>) : "–"}
                  </span>
                </Meta>
                <Meta label="Projects">{d.profile.projects.length ? d.profile.projects.join("; ") : "–"}</Meta>
              </dl>
            ) : (
              <p className="text-sm text-ink-soft">No profile yet (it is built after the introduction).</p>
            )}
            {d.resumeClaims.length ? (
              <div>
                <h3 className="text-xs text-ink-soft">Resume claims</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink marker:text-stone">
                  {d.resumeClaims.map((c, i) => (
                    <li key={i}>
                      {c.claim}
                      {c.project ? <span className="text-ink-soft"> ({c.project})</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <details className="group rounded-md border border-line bg-white/50">
              <summary className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-medium text-ink ${focusRing}`}>
                Memory notes ({d.memoryNotes.length})
                <ChevronDown aria-hidden size={16} className="text-ink-soft transition-transform duration-200 ease-brand group-open:rotate-180" />
              </summary>
              <ul className="space-y-2 border-t border-line px-4 py-3 text-sm">
                {d.memoryNotes.length ? (
                  d.memoryNotes.map((m) => (
                    <li key={m.questionId} className="grid grid-cols-[2.5rem_1fr] gap-2">
                      <span className="tnum text-ink-soft">{m.questionNumber ? `Q${m.questionNumber}` : "–"}</span>
                      <span className="text-ink">{m.note}</span>
                    </li>
                  ))
                ) : (
                  <li className="text-ink-soft">No notes yet.</li>
                )}
              </ul>
            </details>
          </section>
        </div>

        <aside className="order-1 lg:order-2">
          <div className="print-static space-y-8 lg:sticky lg:top-24">
            <section aria-labelledby="score-h" className="space-y-4">
              <Eyebrow>Overall score</Eyebrow>
              <h2 id="score-h" className="sr-only">
                Overall score
              </h2>
              <p className="tnum font-display text-5xl font-medium tracking-tight text-ink">{formatPercent(d.overall.current)}</p>
              {overridden ? (
                <dl className="grid grid-cols-2 gap-3 rounded-md border border-line bg-white/60 p-3 text-sm">
                  <div>
                    <dt className="text-xs text-ink-soft">Scorer</dt>
                    <dd className="tnum text-ink">{formatPercent(d.overall.original)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-soft">With overrides</dt>
                    <dd className="tnum font-medium text-ink">{formatPercent(d.overall.current)}</dd>
                  </div>
                </dl>
              ) : null}
              <p className="text-xs text-ink-soft">
                {d.overall.counted} scored question{d.overall.counted === 1 ? "" : "s"}. Advisory only.
              </p>
              {d.questions.length ? (
                <ul className="space-y-0 lg:space-y-2.5" aria-label="Per question">
                  {d.questions.map((q) => (
                    <li key={q.id} className="grid grid-cols-[2.75rem_minmax(0,1fr)_3.25rem] items-center gap-2 text-sm">
                      <a href={`#q-${q.number}`} className={`tnum flex min-h-11 items-center rounded-sm text-ink-soft hover:text-ink lg:min-h-0 ${focusRing}`}>
                        Q{q.number}
                      </a>
                      <svg aria-hidden viewBox="0 0 100 6" preserveAspectRatio="none" className="h-1.5 w-full">
                        <rect width="100" height="6" rx="3" className="fill-ink/[0.07]" />
                        {q.percent !== null ? <rect width={q.percent} height="6" rx="3" className="fill-ink/70" /> : null}
                      </svg>
                      <span className="tnum text-right text-ink">{q.percent === null ? <span className="text-xs text-ink-soft">pending</span> : formatPercent(q.percent, 0)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
            <section aria-labelledby="how-h" className="space-y-2 rounded-lg bg-sage/50 p-4 text-sm leading-6 text-ink">
              <h2 id="how-h" className="flex items-center gap-2 font-sans text-sm font-medium">
                <Info aria-hidden size={16} className="text-sage-ink" /> How this score is computed
              </h2>
              <ul className="list-disc space-y-1 pl-5 marker:text-sage-ink">
                <li>The AI scores each rubric criterion from 0 to 4, with quotes as evidence.</li>
                <li>Each question is a weighted average of its criteria, using the rubric weights.</li>
                <li>The overall is the average of the scored questions, computed in code. The AI never computes it.</li>
                <li>Flags and integrity signals never change scores. It is advice for a human decision.</li>
              </ul>
            </section>
            <div className="no-print flex flex-col items-start gap-1 border-t border-line pt-6">
              <ExportCandidate userId={d.userId} />
              <DeleteInterview interviewId={d.id} email={d.email} afterHref={backHref} />
              <DeleteCandidateData userId={d.userId} email={d.email} afterHref={backHref} />
            </div>
          </div>
        </aside>
      </div>
    </article>
  );
}

function Severity({ level }: { level: "low" | "medium" | "high" }) {
  const dots = level === "high" ? 3 : level === "medium" ? 2 : 1;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink">
      <span aria-hidden className="inline-flex gap-0.5">
        {[1, 2, 3].map((n) => (
          <span key={n} className={`size-1.5 rounded-full ${n <= dots ? "bg-ink/70" : "bg-ink/15"}`} />
        ))}
      </span>
      {level[0].toUpperCase() + level.slice(1)}
    </span>
  );
}

function ScoreDots({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span className="text-xs text-ink-soft">–</span>;
  return (
    <span className="inline-flex items-center gap-2" role="img" aria-label={`${label}: ${value} of 4`}>
      <span aria-hidden className="inline-flex gap-1">
        {[1, 2, 3, 4].map((n) => (
          <span key={n} className={`size-2 rounded-full ${n <= value ? "bg-ink" : "bg-ink/15"}`} />
        ))}
      </span>
      <span aria-hidden className="tnum text-sm font-medium text-ink">{value}</span>
    </span>
  );
}

function CriterionRow({ c }: { c: CriterionDetail }) {
  const changed = c.override && c.originalScore !== null && c.override.newScore !== c.originalScore;
  return (
    <li className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_9.5rem] sm:gap-6">
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-medium text-ink">
          {c.criterion} <span className="tnum font-normal text-ink-soft">· weight {c.weight}</span>
        </p>
        <p className="text-xs leading-5 text-ink-soft">{c.description}</p>
        {c.rationale ? <p className="text-sm leading-6 text-ink">{c.rationale}</p> : null}
        {c.evidence.length ? (
          <ul className="space-y-1.5">
            {c.evidence.map((e, i) => (
              <li key={i} className="border-l-2 border-coral/60 pl-3 text-sm italic leading-6 text-ink-soft">
                &ldquo;{e}&rdquo;
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="space-y-1 sm:text-right">
        <ScoreDots value={c.score} label={c.criterion} />
        {changed ? (
          <p className="tnum text-xs text-ink-soft">
            Scorer gave <span className="line-through decoration-stone">{c.originalScore}</span>, overridden
          </p>
        ) : null}
      </div>
    </li>
  );
}

function QuestionBlock({ q, interviewId }: { q: QuestionDetail; interviewId: string }) {
  const scored = q.reportState === "ok";
  return (
    <li id={`q-${q.number}`} className="scroll-mt-24 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="tnum font-display text-lg font-medium text-ink">Q{q.number}</span>
        <Chip>{SOURCE_LABELS[q.source]}</Chip>
        <ReportBadge state={q.reportState} />
        {scored ? (
          <span className="tnum ml-auto text-sm text-ink">
            {q.originalPercent !== q.percent ? (
              <>
                <span className="text-ink-soft line-through decoration-stone">{formatPercent(q.originalPercent, 0)}</span>{" "}
              </>
            ) : null}
            <span className="font-medium">{formatPercent(q.percent, 0)}</span>
          </span>
        ) : null}
      </div>
      <p className="max-w-[68ch] text-base leading-7 text-ink">{q.text}</p>
      {scored ? (
        <>
          <ul className="divide-y divide-line border-y border-line">
            {q.criteria.map((c) => (
              <CriterionRow key={c.criterion} c={c} />
            ))}
          </ul>
          {q.strengths.length || q.gaps.length ? (
            <div className="grid gap-6 sm:grid-cols-2">
              <List title="Strengths" items={q.strengths} />
              <List title="Gaps" items={q.gaps} />
            </div>
          ) : null}
          <details className="no-print group rounded-md border border-line bg-white/50">
            <summary className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-medium text-ink ${focusRing}`}>
              Override a score
              <ChevronDown aria-hidden size={16} className="text-ink-soft transition-transform duration-200 ease-brand group-open:rotate-180" />
            </summary>
            <div className="border-t border-line p-4">
              <OverrideForm interviewId={interviewId} questionId={q.id} criteria={q.criteria.map((c) => ({ criterion: c.criterion, score: c.score }))} />
            </div>
          </details>
        </>
      ) : q.reportState === "not_scored" ? (
        <p className="text-sm text-ink-soft">Not scored yet. Scoring runs when the question is finished.</p>
      ) : (
        <div className="space-y-3 rounded-md bg-stone-wash p-4">
          <p className="text-sm font-medium text-ink">Scoring pending</p>
          <p className="text-sm text-ink-soft">
            The scorer didn&rsquo;t return a usable result yet ({q.attempts} attempt{q.attempts === 1 ? "" : "s"}). The answer is saved; scoring can run again.
          </p>
          <div className="no-print">
            <RetryScoring interviewId={interviewId} questionId={q.id} />
          </div>
        </div>
      )}
    </li>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4 className="font-sans text-xs text-ink-soft">{title}</h4>
      {items.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink marker:text-stone">
          {items.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-ink-soft">–</p>
      )}
    </div>
  );
}

const LABEL_TEXT: Record<TranscriptItem["label"], string> = {
  intro: "Intro",
  question: "Question",
  "follow-up": "Follow-up",
  clarification: "Clarification",
  "re-ask": "Re-ask",
  closing: "Closing",
};

function TurnRow({ t, name }: { t: TranscriptItem; name: string }) {
  const candidate = t.role === "candidate";
  const segments = candidate ? highlightSegments(t.text, t.highlights) : [{ text: t.text, mark: false }];
  return (
    <li className={`print-avoid grid gap-2 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-6 ${candidate ? "" : ""}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 sm:block sm:space-y-1">
        <p className={`text-sm font-medium ${candidate ? "text-ink" : "text-ink-soft"}`}>{candidate ? name.split(" ")[0] : "Interviewer"}</p>
        <p className="tnum text-xs text-ink-soft">
          {t.questionNumber ? `Q${t.questionNumber} · ` : ""}
          {LABEL_TEXT[t.label]}
          {t.inputMode === "voice" ? " · voice (machine transcript)" : ""}
        </p>
        <p className="tnum text-xs text-ink-soft">
          {formatTime(t.at)}
          {t.answerMs !== null ? ` · ${formatAnswerTime(t.answerMs)}` : ""}
        </p>
      </div>
      <div className="min-w-0 space-y-1.5">
        <p className={`max-w-[68ch] whitespace-pre-wrap text-[15px] leading-7 ${candidate ? "text-ink" : "text-ink-soft"}`}>
          {segments.map((s, i) =>
            s.mark ? (
              <mark key={i} className="rounded-[3px] bg-coral-wash px-0.5 text-ink">
                {s.text}
              </mark>
            ) : (
              <span key={i}>{s.text}</span>
            ),
          )}
        </p>
        {t.why ? <WhyLine why={t.why} latency={t.latency} /> : null}
      </div>
    </li>
  );
}

function WhyLine({ why, latency }: { why: NonNullable<TranscriptItem["why"]>; latency: TranscriptItem["latency"] }) {
  const read = why.quality ? QUALITY_LABELS[why.quality] ?? why.quality : null;
  const facts = [
    read ? `answer read as ${read}` : null,
    why.source === "fallback" ? "fallback text (model unavailable)" : null,
    latency?.endToReplyStartMs != null ? `first sound ${formatMs(latency.endToReplyStartMs)} after they stopped` : latency?.firstSentenceMs != null ? `reply ready in ${formatMs(latency.firstSentenceMs)}` : null,
    latency?.fallbacks ? `${latency.fallbacks} voice fallback${latency.fallbacks === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <p className="max-w-[68ch] border-l-2 border-line pl-3 text-xs leading-5 text-ink-soft">
      <span className="font-medium text-ink">Why this was asked:</span> {decisionLabel(why.decision)}
      {why.reason ? `. ${why.reason.replace(/\.$/, "")}.` : "."}
      {facts.length ? <span className="tnum"> ({facts.join(" · ")})</span> : null}
    </p>
  );
}
