"use client";

// Candidate interview room (typing mode). Shows only the current interviewer message and the
// candidate's own input box: no history, no scores, no timer, no red error states, no pause.
// The interview is continuous: a refresh resumes the same question (the draft answer is kept in
// this tab's sessionStorage). Integrity data (focus changes, pastes, typing) is collected per answer
// as the demo notice on /start says; pasting is never blocked. No camera or microphone.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, needsSignIn, type AnswerSignals, type CandidateTurn } from "@/components/api";
import { CalmNotice, Card, buttonClass } from "@/components/ui";

type Phase = "loading" | "ready" | "sending" | "received" | "ended";

const RECEIVED_MS = 700;
/** While the candidate types, tell the server they are still here at most this often. */
const KEEPALIVE_MS = 2 * 60_000;
/** Calm retries for 429 / 503 / network problems, with the same idempotency key. */
const RETRY_DELAYS_MS = [1500, 3000, 6000, 12000];
const ENDED_TEXT = "This session has ended. Thank you.";
const MAX_MS = 6 * 60 * 60 * 1000;
const MAX_FOCUS_EVENTS = 50;

const draftKey = (id: string) => `interview-draft:${id}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clampMs = (n: number) => Math.min(MAX_MS, Math.max(0, Math.round(n)));

/** Per-answer integrity data. Reset whenever a new interviewer message is shown. */
function useAnswerSignals() {
  const state = useRef({
    shownAt: 0,
    lostAt: null as number | null,
    lostKind: "blur" as "hidden" | "blur",
    focusLostCount: 0,
    focusLostMs: 0,
    focusEvents: [] as AnswerSignals["focusEvents"],
    pasteCount: 0,
    pastedChars: 0,
    typedChars: 0,
    justPasted: false,
  });

  const reset = useCallback(() => {
    Object.assign(state.current, {
      shownAt: performance.now(),
      lostAt: document.visibilityState === "hidden" ? performance.now() : null,
      focusLostCount: 0,
      focusLostMs: 0,
      focusEvents: [],
      pasteCount: 0,
      pastedChars: 0,
      typedChars: 0,
      justPasted: false,
    });
  }, []);

  useEffect(() => {
    const s = state.current;
    const lost = (kind: "hidden" | "blur") => {
      if (s.lostAt !== null || !s.shownAt) return; // blur + hidden for one switch count once
      s.lostAt = performance.now();
      s.lostKind = kind;
      s.focusLostCount += 1;
    };
    const back = () => {
      if (s.lostAt === null) return;
      const away = performance.now() - s.lostAt;
      s.focusLostMs += away;
      if (s.focusEvents.length < MAX_FOCUS_EVENTS) {
        s.focusEvents.push({ kind: s.lostKind, at: clampMs(s.lostAt - s.shownAt), ms: clampMs(away) });
      }
      s.lostAt = null;
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? lost("hidden") : back());
    const onBlur = () => lost("blur");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", back);
    };
  }, []);

  const onPaste = useCallback((e: React.ClipboardEvent) => {
    // Recorded only; pasting is never blocked.
    state.current.pasteCount += 1;
    state.current.pastedChars += e.clipboardData.getData("text").length;
    state.current.justPasted = true;
  }, []);

  const onTextChange = useCallback((before: string, after: string) => {
    const s = state.current;
    const added = after.length - before.length;
    if (s.justPasted) s.justPasted = false;
    else if (added > 0) s.typedChars += added;
  }, []);

  const snapshot = useCallback((): AnswerSignals => {
    const s = state.current;
    const now = performance.now();
    const openLoss = s.lostAt !== null ? now - s.lostAt : 0;
    return {
      answerMs: clampMs(now - s.shownAt),
      focusLostCount: Math.min(10_000, s.focusLostCount),
      focusLostMs: clampMs(s.focusLostMs + openLoss),
      focusEvents: s.focusEvents.slice(0, MAX_FOCUS_EVENTS),
      pasteCount: Math.min(10_000, s.pasteCount),
      pastedChars: Math.min(1_000_000, s.pastedChars),
      typedChars: Math.min(1_000_000, s.typedChars),
    };
  }, []);

  return useMemo(() => ({ reset, onPaste, onTextChange, snapshot }), [reset, onPaste, onTextChange, snapshot]);
}

export function InterviewRoom() {
  const router = useRouter();
  const [view, setView] = useState<CandidateTurn | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // The answer being sent, with its idempotency key and signals, so a retry never creates a duplicate.
  const pending = useRef<{ key: string; text: string; signals: AnswerSignals } | null>(null);
  const sending = useRef(false);
  const lastPing = useRef(0);
  const signals = useAnswerSignals();

  const showTurn = useCallback(
    (turn: CandidateTurn) => {
      setView(turn);
      signals.reset();
      lastPing.current = Date.now();
    },
    [signals],
  );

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
      const turn = r.data.interview;
      if (!turn) {
        router.replace("/start");
        return;
      }
      if (turn.status === "abandoned") {
        sessionStorage.removeItem(draftKey(turn.interviewId));
        setPhase("ended");
        return;
      }
      showTurn(turn);
      setText(sessionStorage.getItem(draftKey(turn.interviewId)) ?? "");
      setPhase("ready");
    });
    return () => {
      cancelled = true;
    };
  }, [router, showTurn]);

  function onChange(value: string) {
    signals.onTextChange(text, value);
    setText(value);
    if (view) sessionStorage.setItem(draftKey(view.interviewId), value);
    // Keep-alive while typing, so a long answer is never treated as idle.
    if (view && Date.now() - lastPing.current > KEEPALIVE_MS) {
      lastPing.current = Date.now();
      void api<{ interview: CandidateTurn | null }>("/api/interviews/current").then((r) => {
        if (r.ok && (!r.data.interview || r.data.interview.status === "abandoned")) setPhase("ended");
      });
    }
  }

  const send = useCallback(async () => {
    if (!view || sending.current) return;
    const answer = text;
    if (!pending.current || pending.current.text !== answer) {
      pending.current = { key: crypto.randomUUID(), text: answer, signals: signals.snapshot() };
    }
    const body = { idempotencyKey: pending.current.key, text: answer, signals: pending.current.signals };
    sending.current = true;
    setPhase("sending");
    setNotice(null);

    let r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/answer`, { method: "POST", body });
    for (const delay of RETRY_DELAYS_MS) {
      if (r.ok || ![0, 429, 503].includes(r.problem.status)) break;
      setNotice("One moment…");
      await sleep(delay);
      r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/answer`, { method: "POST", body });
    }

    if (r.ok) {
      const turn = r.data;
      pending.current = null;
      sessionStorage.removeItem(draftKey(view.interviewId));
      setNotice(null);
      setPhase("received");
      setTimeout(() => {
        if (turn.done) {
          router.push("/done");
          return;
        }
        showTurn(turn);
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
    if (r.problem.code === "interview_ended") {
      sessionStorage.removeItem(draftKey(view.interviewId));
      setPhase("ended");
      return;
    }
    if (r.problem.code === "interview_finished") {
      router.push("/done");
      return;
    }
    if (r.problem.code === "stale_answer" || r.problem.code === "conflict") {
      pending.current = null;
      setNotice("The interview moved on. Refresh the page to see the current question.");
    } else {
      setNotice("That didn't go through. Your answer is still here, so you can try again.");
    }
    setPhase("ready");
  }, [router, showTurn, signals, text, view]);

  if (phase === "ended") {
    return (
      <Card>
        <p className="text-lg text-ink">{ENDED_TEXT}</p>
      </Card>
    );
  }

  if (phase === "loading" || !view) {
    return <Card>{notice ? <CalmNotice>{notice}</CalmNotice> : <p className="text-sm text-stone">Loading…</p>}</Card>;
  }

  return (
    <Card>
      <p className="text-xs font-medium uppercase tracking-wide text-stone">
        {view.progress.current === 0 ? "Introduction" : `Question ${view.progress.current} of ${view.progress.total}`}
      </p>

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
            onChange={(e) => onChange(e.target.value)}
            onPaste={signals.onPaste}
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
    </Card>
  );
}
