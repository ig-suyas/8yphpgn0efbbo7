// The candidate's microphone: one stream (echo cancellation, noise suppression, auto gain), a level
// analyser (never connected to the speakers) and a MediaRecorder for each answer. The recording stays
// in memory until it is sent; it is never stored by the page.
import { VOICE_CONFIG } from "@/lib/voice/config";
import { rmsLevel, smoothLevel } from "../logic/level";
import type { MicEvent } from "../logic/mic";

const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg"];

export interface Recording {
  blob: Blob;
  durationMs: number;
}

export function browserSupportsVoice(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.isSecureContext !== false &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window.MediaRecorder !== "undefined" &&
    !!(window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext)
  );
}

/** Whether the browser already remembers a microphone grant (no prompt needed). */
export async function micAlreadyGranted(): Promise<boolean> {
  try {
    const p = await navigator.permissions?.query({ name: "microphone" as PermissionName });
    return p?.state === "granted";
  } catch {
    return false;
  }
}

export class MicInput {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private recStart = 0;
  private smoothed = 0;
  private lastAt = 0;

  constructor(private readonly onEvent: (e: MicEvent) => void) {}

  get open(): boolean {
    return !!this.stream?.getAudioTracks().some((t) => t.readyState === "live");
  }

  /** Ask for the mic (shows the browser prompt the first time). Reports granted / error / muted / ended. */
  async start(ctx: AudioContext): Promise<boolean> {
    if (this.open) return true;
    if (this.stream) this.close(); // a lost device: start over with a fresh stream
    this.onEvent({ type: "request" });
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (error) {
      this.onEvent({ type: "error", error });
      return false;
    }
    const track = this.stream.getAudioTracks()[0];
    if (!track) {
      this.onEvent({ type: "error", error: { name: "NotFoundError" } });
      return false;
    }
    track.addEventListener("mute", () => this.onEvent({ type: "muted" }));
    track.addEventListener("unmute", () => this.onEvent({ type: "unmuted" }));
    track.addEventListener("ended", () => this.onEvent({ type: "ended" }));
    this.source = ctx.createMediaStreamSource(this.stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.source.connect(this.analyser); // analysis only: never to the speakers
    this.buf = new Float32Array(this.analyser.fftSize);
    this.smoothed = 0;
    this.lastAt = performance.now();
    this.onEvent({ type: "granted" });
    if (track.muted) this.onEvent({ type: "muted" });
    return true;
  }

  /** Smoothed mic level 0..1 (call ~30 times a second). */
  level(): number {
    if (!this.analyser || !this.buf) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    const now = performance.now();
    this.smoothed = smoothLevel(this.smoothed, rmsLevel(this.buf), now - this.lastAt, 30, 220);
    this.lastAt = now;
    return this.smoothed;
  }

  startRecording(): boolean {
    if (!this.stream) return false;
    this.discardRecording();
    const mimeType = RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
    try {
      this.recorder = new MediaRecorder(this.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_CONFIG.audioBitsPerSecond });
    } catch {
      return false;
    }
    const chunks: Blob[] = [];
    this.chunks = chunks;
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    this.recorder.start(1000);
    this.recStart = performance.now();
    return true;
  }

  /**
   * Cut the recording at a pause: stop this recorder (its audio is returned as one complete file) and
   * start a fresh one at once, so the rest of the answer keeps recording. The few milliseconds between
   * the two fall inside the pause.
   */
  async cut(): Promise<Recording | null> {
    const rec = this.stopRecording();
    this.startRecording();
    return rec;
  }

  /** Re-attach the level analyser to a new AudioContext (after the output device changed). */
  reattach(ctx: AudioContext): void {
    if (!this.stream) return;
    this.source?.disconnect();
    this.source = ctx.createMediaStreamSource(this.stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.source.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
  }

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  /** Stop and return the answer audio. */
  stopRecording(): Promise<Recording | null> {
    const rec = this.recorder;
    if (!rec || rec.state === "inactive") return Promise.resolve(null);
    const durationMs = Math.round(performance.now() - this.recStart);
    // This recorder's chunks: a recorder started right after (cut) collects into a new array.
    const chunks = this.chunks;
    this.recorder = null;
    return new Promise((resolve) => {
      rec.onstop = () => {
        const type = rec.mimeType || chunks[0]?.type || "audio/webm";
        const blob = new Blob(chunks, { type });
        resolve(blob.size ? { blob, durationMs } : null);
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
  }

  discardRecording(): void {
    const rec = this.recorder;
    this.recorder = null;
    this.chunks = [];
    if (rec && rec.state !== "inactive") {
      rec.ondataavailable = null;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    }
  }

  close(): void {
    this.discardRecording();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.source = null;
    this.analyser = null;
  }
}
