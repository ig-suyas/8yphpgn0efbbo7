"use client";

// Candidate interview room (typing mode). Shows only the current interviewer message and the
// candidate's own input box: no history, no scores, no timer, no red error states.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, needsSignIn, type CandidateTurn } from "@/components/api";
import { CalmNotice, Card, buttonClass, secondaryButtonClass } from "@/components/ui";

type Phase = "loading" | "ready" | "sending" | "received" | "paused";

const RECEIVED_MS = 700;

export function InterviewRoom() {
  const router = useRouter();
  const [view, setView] = useState<CandidateTurn | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // The answer being sent, with its idempotency key, so a retry never creates a duplicate.
  const pending = useRef<{ key: string; text: string } | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api<{ interview: CandidateTurn | null }>("/api/interviews/current").then((r) => {
      if (cancelled) return;
      if (needsSignIn(r)) {
        router.push("/sign-in");
        return;
      }
      if (!r.ok) {
        setNotice("We couldn't load your interview just now. Please refresh the page in a moment.");
        return;
      }
      if (!r.data.interview) {
        router.replace("/start");
        return;
      }
      setView(r.data.interview);
      setPhase(r.data.interview.status === "paused" ? "paused" : "ready");
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const send = useCallback(async () => {
    if (!view || sending.current) return;
    const answer = text;
    if (!pending.current || pending.current.text !== answer) {
      pending.current = { key: crypto.randomUUID(), text: answer };
    }
    sending.current = true;
    setPhase("sending");
    setNotice(null);

    const r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/answer`, {
      method: "POST",
      body: { idempotencyKey: pending.current.key, text: answer },
    });

    if (r.ok) {
      pending.current = null;
      setPhase("received");
      setTimeout(() => {
        if (r.data.done) {
          router.push("/done");
          return;
        }
        setView(r.data);
        setText("");
        setPhase("ready");
        sending.current = false;
      }, RECEIVED_MS);
      return;
    }

    sending.current = false;
    if (needsSignIn(r)) {
      router.push("/sign-in");
      return;
    }
    if (r.problem.code === "interview_paused") {
      setPhase("paused");
      return;
    }
    if (r.problem.code === "interview_finished") {
      router.push("/done");
      return;
    }
    if (r.problem.code === "stale_answer" || r.problem.code === "conflict") {
      pending.current = null;
      setNotice("The interview moved on. Refresh the page to see the current question.");
    } else if (r.problem.status === 429) {
      setNotice("Please wait a moment, then try again. Your answer is still here.");
    } else {
      setNotice("That didn't go through. Your answer is still here, so you can try again.");
    }
    setPhase("ready");
  }, [router, text, view]);

  async function togglePause() {
    if (!view || sending.current) return;
    const action = phase === "paused" ? "resume" : "pause";
    const r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/${action}`, { method: "POST" });
    if (r.ok) {
      setView(r.data);
      setPhase(r.data.status === "paused" ? "paused" : "ready");
      setNotice(null);
    } else if (needsSignIn(r)) {
      router.push("/sign-in");
    } else {
      setNotice("That didn't go through. Please try again in a moment.");
    }
  }

  if (phase === "loading" || !view) {
    return <Card>{notice ? <CalmNotice>{notice}</CalmNotice> : <p className="text-sm text-stone">Loading…</p>}</Card>;
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs font-medium uppercase tracking-wide text-stone">
          Question {view.progress.current} of {view.progress.total}
        </p>
        <button type="button" onClick={togglePause} disabled={phase === "sending" || phase === "received"} className={secondaryButtonClass}>
          {phase === "paused" ? "Resume" : "Pause"}
        </button>
      </div>

      {phase === "paused" ? (
        <div className="mt-6 space-y-4">
          <p className="text-base text-ink">Your interview is paused. Resume whenever you&apos;re ready.</p>
        </div>
      ) : (
        <>
          <p aria-live="polite" className="mt-6 whitespace-pre-line text-lg text-ink">
            {phase === "received" ? "Got it." : view.message}
          </p>

          <form
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label className="block">
              <span className="sr-only">Your answer</span>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={7}
                maxLength={6000}
                disabled={phase !== "ready"}
                placeholder="Type your answer here"
                className="block w-full rounded-md border border-line bg-white px-3 py-2 text-base text-ink disabled:opacity-60"
              />
            </label>
            {notice && <CalmNotice>{notice}</CalmNotice>}
            <button type="submit" disabled={phase !== "ready"} className={buttonClass}>
              {phase === "sending" ? "Sending…" : "Send answer"}
            </button>
          </form>
        </>
      )}
    </Card>
  );
}
