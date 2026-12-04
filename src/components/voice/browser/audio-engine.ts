// Web Audio output for the interviewer's voice.
//
//  - Gapless: every buffer is scheduled on the audio clock right after the previous one (plus a short
//    breath between sentences), never started "when the previous ended" from JavaScript.
//  - No pops: each buffer gets a short gain ramp at both ends (the audio itself is also faded).
//  - Interruptions fade out over 50 ms instead of cutting.
//  - One analyser after the master gain drives the orb's ring (audioLevel).
//  - A device change that changes the output sample rate (Bluetooth headsets switching profiles)
//    recreates the context quietly between sentences; the mic re-attaches through onRecreate().
//
// iOS Safari / autoplay: the AudioContext is created and resumed inside a user gesture (unlock()).
import { VOICE_CONFIG } from "@/lib/voice/config";
import { createLevelStore, rmsLevel, smoothLevel, type LevelStore } from "../logic/level";
import type { Scheduled } from "../logic/speech-queue";

/** Gain ramp at each buffer boundary (seconds). */
const EDGE_S = 0.006;
/** Earliest start from "now" (scheduling headroom, seconds). */
const LEAD_S = 0.03;

interface Voice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  end: number;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private voices = new Set<Voice>();
  /** Audio-clock time when the last scheduled buffer ends. */
  private tail = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private smoothed = 0;
  private last = 0;
  private recreateListeners = new Set<(ctx: AudioContext) => void>();
  private deviceWatch = false;
  /** Interviewer loudness 0..1 while audio plays; NaN when nothing is playing. */
  readonly output: LevelStore = createLevelStore(Number.NaN);

  /** Call synchronously inside a click/tap handler. Safe to call more than once. */
  unlock(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) this.create(AC);
    if (this.ctx!.state !== "running") void this.ctx!.resume().catch(() => {});
    // A one-sample silent buffer started in the gesture unlocks output on iOS.
    try {
      const b = this.ctx!.createBuffer(1, 1, this.ctx!.sampleRate);
      const s = this.ctx!.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx!.destination);
      s.start();
    } catch {
      /* ignore */
    }
    this.watchDevices(AC);
    return this.ctx;
  }

  private create(AC: typeof AudioContext) {
    const ctx = new AC({ latencyHint: "interactive" });
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.master.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.tail = 0;
    // iOS can "interrupt" the context (a call, Siri); bring it back when possible.
    ctx.onstatechange = () => {
      if (this.ctx === ctx && (ctx.state as string) === "interrupted") void ctx.resume().catch(() => {});
    };
  }

  /** Recreate the context when the default output's sample rate changes (quietly, between sentences). */
  private watchDevices(AC: typeof AudioContext) {
    if (this.deviceWatch || !navigator.mediaDevices?.addEventListener) return;
    this.deviceWatch = true;
    navigator.mediaDevices.addEventListener("devicechange", () => {
      const ctx = this.ctx;
      if (!ctx) return;
      let rate = ctx.sampleRate;
      try {
        const probe = new AC();
        rate = probe.sampleRate;
        void probe.close().catch(() => {});
      } catch {
        return;
      }
      if (rate === ctx.sampleRate) return;
      const swap = () => {
        if (this.playing) {
          setTimeout(swap, 300);
          return;
        }
        void ctx.close().catch(() => {});
        this.create(AC);
        void this.ctx!.resume().catch(() => {});
        this.recreateListeners.forEach((l) => l(this.ctx!));
      };
      swap();
    });
  }

  /** Called with the new context after a quiet recreate (the mic re-attaches its analyser). */
  onRecreate(listener: (ctx: AudioContext) => void): () => void {
    this.recreateListeners.add(listener);
    return () => this.recreateListeners.delete(listener);
  }

  get unlocked(): boolean {
    return !!this.ctx && this.ctx.state === "running";
  }

  get playing(): boolean {
    return this.voices.size > 0;
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    if (!this.ctx) throw new Error("audio locked");
    return this.ctx.decodeAudioData(data);
  }

  fromSamples(samples: Float32Array, rate: number): AudioBuffer {
    if (!this.ctx) throw new Error("audio locked");
    const b = this.ctx.createBuffer(1, samples.length, rate);
    b.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    return b;
  }

  /** perf-time of an audio-clock time (including the output latency). */
  private perfOf(t: number): number {
    const ctx = this.ctx!;
    const latency = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
    return performance.now() + (t - ctx.currentTime) * 1000 + latency;
  }

  /**
   * Schedule a buffer right after everything already scheduled, with `gapMs` of breath in between
   * (none when nothing is playing). Returns its start/end times; `ended` resolves when it finishes or
   * is stopped.
   */
  enqueue(buffer: AudioBuffer, signal: AbortSignal, gapMs: number = VOICE_CONFIG.sentenceGapMs): Scheduled {
    const ctx = this.ctx;
    if (!ctx || !this.master) throw new Error("audio locked");
    // A context swapped with an old-rate buffer still plays correctly (Web Audio resamples).
    const now = ctx.currentTime + LEAD_S;
    const busy = this.voices.size > 0 && this.tail > ctx.currentTime;
    const start = busy ? Math.max(now, this.tail + gapMs / 1000) : now;
    const end = start + buffer.duration;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(1, start + Math.min(EDGE_S, buffer.duration / 4));
    gain.gain.setValueAtTime(1, Math.max(start, end - EDGE_S));
    gain.gain.linearRampToValueAtTime(0, end);
    src.connect(gain);
    gain.connect(this.master);
    // The master may still be faded from an interruption: restore it for new speech.
    this.master.gain.cancelScheduledValues(ctx.currentTime);
    this.master.gain.setValueAtTime(1, ctx.currentTime);
    const v: Voice = { src, gain, end };
    this.voices.add(v);
    this.tail = Math.max(this.tail, end);
    const ended = new Promise<number>((resolve) => {
      const finish = () => {
        signal.removeEventListener("abort", stop);
        this.voices.delete(v);
        try {
          gain.disconnect();
        } catch {
          /* ignore */
        }
        if (this.voices.size === 0) this.stopMeter();
        resolve(performance.now());
      };
      const stop = () => {
        try {
          src.stop();
        } catch {
          finish();
        }
      };
      src.onended = finish;
      if (signal.aborted) {
        queueMicrotask(finish);
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
    });
    this.startMeter();
    src.start(start);
    return { startAt: this.perfOf(start), endAt: this.perfOf(end), ended };
  }

  /** Play one buffer now (backchannels, single lines). Resolves when it ends or is stopped. */
  async play(buffer: AudioBuffer, signal: AbortSignal): Promise<void> {
    await this.enqueue(buffer, signal, 0).ended;
  }

  /** Fade everything out over `ms`, then stop it (an interruption, never a hard cut). */
  fadeOut(ms: number = VOICE_CONFIG.interruptFadeMs): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.voices.size === 0) return;
    const t = ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0, t + ms / 1000);
    for (const v of this.voices) {
      try {
        v.src.stop(t + ms / 1000 + 0.005);
      } catch {
        /* ignore */
      }
    }
    this.tail = 0;
  }

  stop(): void {
    this.fadeOut();
  }

  private startMeter() {
    if (this.timer) return;
    this.smoothed = 0;
    this.last = performance.now();
    // ~30 Hz; an interval keeps running when rAF is throttled.
    this.timer = setInterval(() => {
      if (!this.analyser || !this.buf) return;
      this.analyser.getFloatTimeDomainData(this.buf);
      const now = performance.now();
      this.smoothed = smoothLevel(this.smoothed, Math.min(1, rmsLevel(this.buf) * 1.6), now - this.last);
      this.last = now;
      this.output.set(this.smoothed);
    }, 33);
  }

  private stopMeter() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.output.set(Number.NaN);
  }

  close(): void {
    for (const v of this.voices) {
      try {
        v.src.stop();
      } catch {
        /* ignore */
      }
    }
    this.voices.clear();
    this.stopMeter();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
    this.analyser = null;
  }
}
