"use client";
// The avatar canvas. Imported ONLY through next/dynamic (ssr: false) from InterviewerStage and the dev
// preview, so three.js lands in its own chunk that the landing, sign-in and start pages never load.
// The canvas is decorative (aria-hidden); the interviewer's message stays in text elsewhere.
import { useEffect, useRef } from "react";
import type { AvatarConfig } from "./config";
import type { AvatarDebug, InterviewerState } from "./logic/types";
import { createAvatarRenderer, type AvatarHandle, type Framing } from "./renderer";

export interface AvatarCanvasProps {
  state: InterviewerState;
  audioLevel?: number;
  speechText?: string;
  reducedMotion: boolean;
  framing: Framing;
  config?: Partial<AvatarConfig>;
  debug?: AvatarDebug;
  onReady?: () => void;
  /** Called once if the avatar cannot load, throws, or loses its WebGL context. */
  onFail: (e: unknown) => void;
}

/** Set at build time by next.config.ts only when public/avatar/avatar.glb or .vrm exists. */
const MODEL_URL = process.env.NEXT_PUBLIC_AVATAR_MODEL || "";

export default function AvatarCanvas({ state, audioLevel, speechText, reducedMotion, framing, config, debug, onReady, onFail }: AvatarCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<AvatarHandle | null>(null);
  const latest = useRef({ state, audioLevel, speechText, reducedMotion, debug });
  const callbacks = useRef({ onReady, onFail });
  useEffect(() => {
    latest.current = { state, audioLevel, speechText, reducedMotion, debug };
    callbacks.current = { onReady, onFail };
  });

  // Create once per mount (framing/config are fixed for a stage); dispose everything on unmount.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    // Create the renderer only once the host has a size: the hidden stage (desktop column on a
    // phone, or the phone bubble on a desktop) never makes a WebGL context.
    let ro: ResizeObserver | null = null;
    const start = async () => {
      let model = null;
      if (MODEL_URL) {
        const { loadModel } = await import("./renderer/model");
        model = await loadModel(MODEL_URL);
      }
      if (cancelled) {
        model?.dispose();
        return;
      }
      handle.current = createAvatarRenderer(el, {
        framing,
        config,
        model,
        onReady: () => callbacks.current.onReady?.(),
        onError: (e) => callbacks.current.onFail(e),
      });
      handle.current.setInput(latest.current);
    };
    const begin = () => {
      ro?.disconnect();
      ro = null;
      start().catch((e) => {
        if (!cancelled) callbacks.current.onFail(e);
      });
    };
    if (el.clientWidth > 0 && el.clientHeight > 0) begin();
    else {
      ro = new ResizeObserver(() => {
        if (el.clientWidth > 0 && el.clientHeight > 0) begin();
      });
      ro.observe(el);
    }
    return () => {
      cancelled = true;
      ro?.disconnect();
      handle.current?.dispose();
      handle.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- built once per mount by design
  }, []);

  useEffect(() => {
    handle.current?.setInput({ state, audioLevel, speechText, reducedMotion, debug });
  }, [state, audioLevel, speechText, reducedMotion, debug]);

  return <div ref={host} aria-hidden className="absolute inset-0" />;
}
