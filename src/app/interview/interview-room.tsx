"use client";

// Candidate interview room. Voice mode (default where the browser supports it): the interviewer
// speaks, the candidate answers out loud, the audio is turned into text on the server and never comes
// back. Typing mode (always available): the current message and the candidate's own input box.
// Either way: no history, no transcript, no scores, no timer, no red error states, no pause.
// The interview is continuous: a refresh resumes the same question (a typed draft is kept in this
// tab's sessionStorage). Integrity data (focus changes, pastes, typing) is collected per answer as the
// demo notice on /start says; pasting is never blocked. The microphone only in voice mode. The camera is
// an optional self-view in the call, off by default, local only (never recorded, sent or analysed).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, apiForm, apiStream, needsSignIn, type AnswerSignals, type ApiResult, type CandidateTurn } from "@/components/api";
import { EndScreen } from "@/components/candidate/end-screen";
import { InterviewRoomView, type RoomNotice } from "@/components/candidate/room-view";
import type { Tail } from "@/components/voice/logic/turn-taking";
import { useVoiceRoom, type AnswerChunk, type AnswerEnd, type ReplySink } from "@/components/voice/use-voice-room";
import { useSelfView } from "@/components/voice/use-self-view";
import type { VoiceNotice } from "@/components/voice/call-view";

type Phase = "loading" | "ready" | "sending" | "received" | "ended";

const RECEIVED_MS = 700;
/** Calm retries for one answer chunk (it is re-sent once more before the answer is finished). */
const CHUNK_RETRY_MS = [600, 1500];
/** While the candidate types, tell the server they are still here at most this often. */
const KEEPALIVE_MS = 2 * 60_000;
/** Calm retries for 429 / 503 / network problems, with the same idempotency key. */
const RETRY_DELAYS_MS = [1500, 3000, 6000, 12000];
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
  const [turnKey, setTurnKey] = useState(0);
  const [phase, setPhase] = useState<Phase>("loading");
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<RoomNotice>(null);
  const [voiceNotice, setVoiceNotice] = useState<VoiceNotice>(null);
  // The answer being sent, with its idempotency key and signals, so a retry never creates a duplicate.
  const pending = useRef<{ key: string; text: string; signals: AnswerSignals } | null>(null);
  // A spoken answer: its chunks (kept in memory until the server has them) and, once finished, its end.
  type VoiceAnswer = { key: string; chunks: Map<number, { chunk: AnswerChunk; sent: Promise<boolean> }>; end?: AnswerEnd; signals?: AnswerSignals };
  const voiceAnswer = useRef<VoiceAnswer | null>(null);
  const pendingVoice = useRef<VoiceAnswer | null>(null);
  /** The reply currently streaming (a new answer after a barge-in waits for it). */
  const inflight = useRef<Promise<void>>(Promise.resolve());
  /** The voice room's reply() (the voice room is created below, with these callbacks). */
  const voiceReply = useRef<(() => ReplySink) | null>(null);
  const sending = useRef(false);
  const lastPing = useRef(0);
  const signals = useAnswerSignals();

  const showTurn = useCallback(
    (turn: CandidateTurn) => {
      setView(turn);
      setTurnKey((k) => k + 1);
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
        setNotice("load_failed");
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

  /** Tell the server the candidate is still here (typing or talking), at most every 2 minutes. */
  const keepAlive = useCallback(() => {
    if (!view || Date.now() - lastPing.current <= KEEPALIVE_MS) return;
    lastPing.current = Date.now();
    void api<{ interview: CandidateTurn | null }>("/api/interviews/current").then((r) => {
      if (r.ok && (!r.data.interview || r.data.interview.status === "abandoned")) setPhase("ended");
    });
  }, [view]);

  function onChange(value: string) {
    signals.onTextChange(text, value);
    setText(value);
    if (view) sessionStorage.setItem(draftKey(view.interviewId), value);
    // Keep-alive while typing, so a long answer is never treated as idle.
    keepAlive();
  }

  /** A reply arrived: "Got it" for a moment, then the next message (or the end). */
  const onAnswered = useCallback(
    (turn: CandidateTurn, interviewId: string) => {
      sessionStorage.removeItem(draftKey(interviewId));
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
    },
    [router, showTurn],
  );

  /** A send failed after retries. Returns false when the page moved elsewhere. */
  const onProblem = useCallback(
    (r: Extract<ApiResult<unknown>, { ok: false }>, interviewId: string): boolean => {
      sending.current = false;
      if (needsSignIn(r)) {
        router.push("/sign-in");
        return false;
      }
      if (r.problem.code === "interview_ended") {
        sessionStorage.removeItem(draftKey(interviewId));
        setPhase("ended");
        return false;
      }
      if (r.problem.code === "interview_finished") {
        router.push("/done");
        return false;
      }
      return true;
    },
    [router],
  );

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
      setNotice("retrying");
      await sleep(delay);
      r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/answer`, { method: "POST", body });
    }

    if (r.ok) {
      pending.current = null;
      onAnswered(r.data, view.interviewId);
      return;
    }
    if (!onProblem(r, view.interviewId)) return;
    if (r.problem.code === "stale_answer" || r.problem.code === "conflict") {
      pending.current = null;
      setNotice("moved_on");
    } else {
      setNotice("failed");
    }
    setPhase("ready");
  }, [onAnswered, onProblem, signals, text, view]);

  const audioUrl = view ? `/api/interviews/${view.interviewId}/answer-audio` : "";

  /** Upload one piece of a spoken answer (transcribed on the server while the candidate talks on). */
  const uploadChunk = useCallback(
    async (key: string, c: AnswerChunk): Promise<{ ok: boolean; tail: Tail | null }> => {
      const f = new FormData();
      f.append("audio", c.blob, "answer");
      f.append("idempotencyKey", key);
      f.append("inputMode", "voice");
      f.append("part", String(c.part));
      f.append("durationMs", String(Math.round(c.durationMs)));
      f.append("peakLevel", c.peakLevel.toFixed(3));
      let r = await apiForm<{ received: true; tail: Tail }>(audioUrl, f);
      for (const delay of CHUNK_RETRY_MS) {
        if (r.ok || ![0, 429, 503].includes(r.problem.status)) break;
        await sleep(delay);
        r = await apiForm<{ received: true; tail: Tail }>(audioUrl, f);
      }
      return r.ok ? { ok: true, tail: r.data.tail } : { ok: false, tail: null };
    },
    [audioUrl],
  );

  const onChunk = useCallback(
    (c: AnswerChunk): Promise<Tail | null> => {
      const a = (voiceAnswer.current ??= { key: crypto.randomUUID(), chunks: new Map() });
      const result = uploadChunk(a.key, c);
      a.chunks.set(c.part, { chunk: c, sent: result.then((r) => r.ok) });
      return result.then((r) => r.tail);
    },
    [uploadChunk],
  );

  /** The reply to a spoken answer arrived: it is being spoken; show it and listen (or finish). */
  const onVoiceTurn = useCallback(
    async (turn: CandidateTurn, sink: ReplySink, interviewId: string) => {
      sessionStorage.removeItem(draftKey(interviewId));
      setNotice(null);
      sending.current = false;
      const spoken = sink.end(turn);
      if (turn.done) {
        setPhase("received");
        await spoken;
        router.push("/done");
        return;
      }
      showTurn(turn);
      setText("");
      setPhase("ready");
    },
    [router, showTurn],
  );

  /**
   * Finish a spoken answer (or, with null, re-send the one kept from a failed send; same key, so the
   * server never saves it twice). The reply streams back and is spoken sentence by sentence.
   */
  const sendVoice = useCallback(
    async (end: AnswerEnd | null) => {
      if (!view) return;
      if (end) {
        const a = voiceAnswer.current ?? { key: crypto.randomUUID(), chunks: new Map() };
        voiceAnswer.current = null;
        pendingVoice.current = { ...a, end, signals: signals.snapshot() };
      }
      const p = pendingVoice.current;
      if (!p?.end) return;
      const run = async () => {
        if (!p.end) return;
        sending.current = true;
        setPhase("sending");
        setNotice(null);
        setVoiceNotice(null);
        // Every piece must be on the server first; a piece that failed is sent once more.
        for (let part = 0; part < p.end.parts; part++) {
          const c = p.chunks.get(part);
          if (!c) continue;
          if (!(await c.sent)) {
            const again = uploadChunk(p.key, c.chunk).then((r) => r.ok);
            p.chunks.set(part, { chunk: c.chunk, sent: again });
            if (!(await again)) {
              sending.current = false;
              setVoiceNotice("send_failed");
              setPhase("ready");
              return;
            }
          }
        }
        const form = () => {
          const f = new FormData();
          f.append("idempotencyKey", p.key);
          f.append("inputMode", "voice");
          f.append("final", "1");
          f.append("parts", String(p.end!.parts));
          f.append("durationMs", String(Math.round(p.end!.durationMs)));
          f.append("peakLevel", p.end!.peakLevel.toFixed(3));
          if (p.signals) f.append("signals", JSON.stringify(p.signals));
          if (p.end!.replyTiming) f.append("replyTiming", JSON.stringify(p.end!.replyTiming));
          return f;
        };
        const newSink = () => voiceReply.current?.() ?? { say: () => {}, end: async () => {}, fail: () => {} };
        let sink = newSink();
        let r = await apiStream<CandidateTurn>(audioUrl, form(), (t, slow) => sink.say(t, slow));
        let sttTries = 0;
        for (const delay of RETRY_DELAYS_MS) {
          // Retried only before anything was spoken (the server's replay is idempotent either way).
          if (r.ok || r.spoke || ![0, 429, 503].includes(r.problem.status)) break;
          // The server already retried speech-to-text with backoff; one more try here, then offer typing.
          if (r.problem.code === "stt_unavailable" && sttTries++ >= 1) break;
          setNotice("retrying");
          await sleep(delay);
          sink = newSink();
          r = await apiStream<CandidateTurn>(audioUrl, form(), (t, slow) => sink.say(t, slow));
        }

        if (r.ok) {
          pendingVoice.current = null;
          await onVoiceTurn(r.data, sink, view.interviewId);
          return;
        }
        if (r.spoke) sink.fail();
        if (!onProblem(r, view.interviewId)) return;
        setNotice(null);
        if (r.problem.code === "stale_answer" || r.problem.code === "conflict") {
          pendingVoice.current = null;
          setNotice("moved_on");
        } else {
          setVoiceNotice("send_failed");
        }
        setPhase("ready");
      };
      // A new answer after a barge-in waits for the reply that is still streaming.
      const next = inflight.current.then(run, run);
      inflight.current = next.catch(() => {});
      await next;
    },
    [audioUrl, onProblem, onVoiceTurn, signals, uploadChunk, view],
  );

  const voice = useVoiceRoom({
    interviewId: view?.interviewId ?? null,
    message: view?.message ?? "",
    turnKey,
    ready: phase === "ready",
    onChunk,
    onAnswerEnd: (e) => void sendVoice(e),
    onActivity: keepAlive,
  });
  useEffect(() => {
    voiceReply.current = voice.reply;
  });

  const typeInstead = () => {
    pendingVoice.current = null;
    voiceAnswer.current = null;
    setVoiceNotice(null);
    voice.typeInstead();
  };
  const listen = () => {
    pendingVoice.current = null;
    voiceAnswer.current = null;
    setVoiceNotice(null);
    voice.useVoice();
  };

  const selfView = useSelfView();
  const stopCamera = selfView.stop;
  // The camera belongs to the call: typing mode has no tiles, so it turns off there.
  useEffect(() => {
    if (voice.mode !== "voice") stopCamera();
  }, [voice.mode, stopCamera]);

  // Whatever ended the interview (Leave, idle, the end screen), the mic, the voice and the camera stop.
  const hangUp = voice.hangUp;
  useEffect(() => {
    if (phase === "ended") {
      hangUp();
      stopCamera();
    }
  }, [phase, hangUp, stopCamera]);

  const leave = async (): Promise<boolean> => {
    if (!view) return false;
    const r = await api<CandidateTurn>(`/api/interviews/${view.interviewId}/leave`, { method: "POST" });
    if (!r.ok && r.problem.status !== 404 && r.problem.status !== 409) return false;
    voice.hangUp();
    selfView.stop();
    setPhase("ended");
    return true;
  };

  if (phase === "ended") return <EndScreen kind="ended" />;

  const loading = phase === "loading" || !view || voice.supported === null;
  const checking = !loading && voice.mode === "voice" && !voice.checked;
  const resuming = (view?.progress.current ?? 0) > 0;

  return (
    <InterviewRoomView
      phase={loading ? "loading" : phase}
      message={view?.message ?? ""}
      progress={view?.progress ?? { current: 0, total: 8 }}
      text={text}
      notice={notice}
      onTextChange={onChange}
      onPaste={signals.onPaste}
      onSubmit={() => void send()}
      onLeave={view ? leave : undefined}
      voice={
        voice.supported === null
          ? undefined
          : {
              mode: voice.mode,
              supported: voice.supported,
              check: checking
                ? { resuming, starting: voice.starting, speaking: voice.soundTest === "playing", onStart: () => voice.start({ test: !resuming }) }
                : undefined,
              turn: voice.turn,
              playing: voice.playing,
              outputLevel: voice.outputLevel,
              mic: voice.mic,
              micLevel: voice.micLevel,
              notice: voiceNotice,
              caption: voice.caption,
              captionsForced: voice.captionsForced,
              announcement: voice.announcement,
              onTypeInstead: typeInstead,
              onListen: listen,
              onResend: () => void sendVoice(null),
              onUseVoice: listen,
              camera: { status: selfView.status, stream: selfView.stream, supported: selfView.supported, onToggle: selfView.toggle },
            }
      }
    />
  );
}
