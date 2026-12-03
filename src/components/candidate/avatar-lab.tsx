"use client";
// DEV ONLY: one avatar pose on a quiet page, at the room's stage size and as the phone bubble.
// `freeze` pins time and the forced parts of the pose so screenshots are repeatable.
import Link from "next/link";
import { LAB_POSES, LAB_SPEECH, type LabPose } from "@/components/avatar/lab-poses";
import { InterviewerStage } from "./interviewer-stage";

export function AvatarLab({ pose, freeze }: { pose: LabPose; freeze: boolean }) {
  const debug = freeze ? pose.debug : pose.debug?.reducedMotion ? { reducedMotion: true } : undefined;
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-10 px-6 py-10 lg:flex-row lg:px-10">
      <div className="flex flex-col items-center gap-6 lg:w-[30rem]">
        <div data-testid="avatar-stage" className="w-[min(24rem,88vw)]">
          <InterviewerStage avatar state={pose.state} speechText={LAB_SPEECH} avatarDebug={debug} avatarConfig={pose.config} size="lg" className="w-full" />
        </div>
        <div className="flex items-center gap-3">
          <div data-testid="avatar-bubble">
            <InterviewerStage avatar state={pose.state} speechText={LAB_SPEECH} avatarDebug={debug} avatarConfig={pose.config} size="sm" className="w-14" />
          </div>
          <p className="text-sm text-ink-soft">{pose.label}</p>
        </div>
      </div>
      <nav aria-label="Avatar poses" className="flex-1">
        <p className="text-xs uppercase tracking-[0.14em] text-ink-soft">Avatar poses (dev only)</p>
        <ul className="mt-4 grid grid-cols-2 gap-x-6 sm:grid-cols-3">
          {LAB_POSES.map((p) => (
            <li key={p.id}>
              <Link
                href={`/dev/candidate-preview?view=avatar&pose=${p.id}${freeze ? "&freeze=1" : ""}`}
                className={`block py-2 text-sm ${p.id === pose.id ? "text-ink underline" : "text-ink-soft hover:text-ink"}`}
              >
                {p.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
