"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, needsSignIn, type CandidateTurn, type Problem } from "@/components/api";
import { CalmNotice, buttonClass } from "@/components/ui";

interface TrackOption {
  id: string;
  title: string;
  description: string;
}

const LEVELS = [
  { id: "intern", label: "Intern" },
  { id: "junior", label: "Junior" },
  { id: "mid", label: "Mid-level" },
  { id: "senior", label: "Senior" },
] as const;

export function StartForm({ tracks }: { tracks: TrackOption[] }) {
  const router = useRouter();
  const [trackId, setTrackId] = useState(tracks[0]?.id ?? "");
  const [level, setLevel] = useState<(typeof LEVELS)[number]["id"]>("junior");
  const [resumeText, setResumeText] = useState("");
  const [active, setActive] = useState<CandidateTurn | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api<{ interview: CandidateTurn | null }>("/api/interviews/current").then((r) => {
      if (!cancelled && r.ok && r.data.interview?.status === "in_progress") setActive(r.data.interview);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    const r = await api<CandidateTurn>("/api/interviews", {
      method: "POST",
      body: { trackId, level, ...(resumeText.trim() ? { resumeText } : {}) },
    });
    if (needsSignIn(r)) {
      router.push("/sign-in");
      return;
    }
    if (r.ok || r.problem.code === "active_interview") {
      router.push("/interview");
      return;
    }
    setProblem(r.problem);
    busyRef.current = false;
    setBusy(false);
  }

  if (active) {
    return (
      <div className="mt-6 space-y-4">
        <CalmNotice>You have an interview in progress.</CalmNotice>
        <Link href="/interview" className={buttonClass}>
          Continue interview
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-6">
      <fieldset>
        <legend className="text-sm font-medium text-ink">Round</legend>
        <div className="mt-3 space-y-2">
          {tracks.map((t) => (
            <label
              key={t.id}
              className="flex cursor-pointer gap-3 rounded-md border border-line p-3 transition-colors hover:bg-sage/40 has-checked:border-ink"
            >
              <input
                type="radio"
                name="track"
                value={t.id}
                checked={trackId === t.id}
                onChange={() => setTrackId(t.id)}
                className="mt-1 accent-ink"
              />
              <span>
                <span className="block text-sm font-medium text-ink">{t.title}</span>
                <span className="block text-xs text-stone">{t.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="block">
        <span className="text-sm font-medium text-ink">Level</span>
        <select
          value={level}
          onChange={(e) => setLevel(e.target.value as typeof level)}
          className="mt-2 block w-full rounded-md border border-line bg-white px-3 py-2 text-sm text-ink"
        >
          {LEVELS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>

      <label className="block">
        <span className="text-sm font-medium text-ink">
          {trackId === "resume" ? "Paste your resume text" : "Paste your resume text (optional)"}
        </span>
        <span className="mt-1 block text-xs text-stone">
          {trackId === "resume"
            ? "Needed for this round. Plain text only. This is a demo, so please use made-up details."
            : "Optional extra context for the interviewer. Plain text only. This is a demo, so please use made-up details."}
        </span>
        <textarea
          value={resumeText}
          onChange={(e) => setResumeText(e.target.value)}
          rows={8}
          maxLength={12000}
          className="mt-2 block w-full rounded-md border border-line bg-white px-3 py-2 text-sm text-ink"
        />
      </label>

      {problem && (
        <CalmNotice>
          {problem.title}
          {problem.detail ? ` ${problem.detail}` : ""}
        </CalmNotice>
      )}

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy || !trackId} className={buttonClass}>
          {busy ? "Starting…" : "Start interview"}
        </button>
        {busy && resumeText.trim() && <span className="self-center text-xs text-stone">Reading your resume…</span>}
      </div>
    </form>
  );
}
