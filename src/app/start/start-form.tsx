"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, needsSignIn, type CandidateTurn, type Problem } from "@/components/api";
import { StartView, type LevelId, type TrackOption } from "@/components/candidate/start-view";

export function StartForm({ tracks }: { tracks: TrackOption[] }) {
  const router = useRouter();
  const [trackId, setTrackId] = useState(tracks[0]?.id ?? "");
  const [level, setLevel] = useState<LevelId>("junior");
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
    if (r.problem.code === "at_capacity") {
      router.push("/capacity");
      return;
    }
    setProblem(r.problem);
    busyRef.current = false;
    setBusy(false);
  }

  return (
    <StartView
      tracks={tracks}
      trackId={trackId}
      level={level}
      resumeText={resumeText}
      busy={busy}
      problem={problem}
      active={Boolean(active)}
      onTrack={setTrackId}
      onLevel={setLevel}
      onResume={setResumeText}
      onSubmit={onSubmit}
    />
  );
}
