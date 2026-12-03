// Web Audio output for the interviewer's voice. Everything (clips and Kokoro audio) plays through one
// AnalyserNode, whose smoothed level drives the stage's lip sync (audioLevel).
//
// iOS Safari / autoplay: the AudioContext is created and resumed inside a user gesture (unlock()),
// which the sound check's buttons call. The same click also primes speechSynthesis.
import { createLevelStore, rmsLevel, smoothLevel, type LevelStore } from "../logic/level";

type Ctx = AudioContext;

export class AudioEngine {
  ctx: Ctx | null = null;
  private analyser: AnalyserNode | null = null;
  private current: AudioBufferSourceNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private smoothed = 0;
  private last = 0;
  /** Interviewer loudness 0..1 while a buffer plays; NaN when no Web Audio speech is playing. */
  readonly output: LevelStore = createLevelStore(Number.NaN);

  /** Call synchronously inside a click/tap handler. Safe to call more than once. */
  unlock(): Ctx | null {
    if (typeof window === "undefined") return null;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) {
      this.ctx = new AC();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.connect(this.ctx.destination);
      this.buf = new Float32Array(this.analyser.fftSize);
    }
    if (this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
    // A one-sample silent buffer started in the gesture unlocks output on iOS.
    try {
      const b = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      s.start();
    } catch {
      /* ignore */
    }
    // Prime speechSynthesis in the same gesture (iOS needs a gesture for the first utterance).
    try {
      if ("speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance("");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      }
    } catch {
      /* ignore */
    }
    return this.ctx;
  }

  get unlocked(): boolean {
    return !!this.ctx && this.ctx.state === "running";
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

  /** Play one buffer through the analyser. Resolves when it ends or is stopped. */
  play(buffer: AudioBuffer, signal: AbortSignal): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.analyser) return Promise.reject(new Error("audio locked"));
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.analyser!);
      this.current = src;
      const done = () => {
        signal.removeEventListener("abort", stop);
        if (this.current === src) {
          this.current = null;
          this.stopMeter();
        }
        resolve();
      };
      const stop = () => {
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
      };
      src.onended = done;
      signal.addEventListener("abort", stop, { once: true });
      this.startMeter();
      src.start();
    });
  }

  stop(): void {
    try {
      this.current?.stop();
    } catch {
      /* ignore */
    }
  }

  private startMeter() {
    if (this.timer) return;
    this.smoothed = 0;
    this.last = performance.now();
    // ~30 Hz is plenty for a mouth; an interval keeps running when rAF is throttled.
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
    this.stop();
    this.stopMeter();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analyser = null;
  }
}
