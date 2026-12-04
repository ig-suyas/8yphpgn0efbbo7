// Main-thread client for the Kokoro worker. The worker (and with it kokoro-js, transformers.js and
// onnxruntime-web) is created only when load() is called: on the interview page, in voice mode.
import { VOICE_CONFIG } from "@/lib/voice/config";
import type { AudioEngine } from "./audio-engine";

export type ModelState = "idle" | "loading" | "ready" | "failed";

export interface ModelStatus {
  state: ModelState;
  /** 0..1 while loading (bytes downloaded / total); 1 when ready. */
  progress: number;
  device?: "webgpu" | "wasm";
}

export interface KokoroClient {
  load(): void;
  status(): ModelStatus;
  subscribe(listener: () => void): () => void;
  ready(): boolean;
  /** Resolves true once the model is ready; false if it failed or `ms` passed first. */
  whenReady(ms: number): Promise<boolean>;
  synth(text: string, o: { slow?: boolean }, signal: AbortSignal): Promise<AudioBuffer>;
  dispose(): void;
}

export function createKokoroClient(engine: AudioEngine): KokoroClient {
  let worker: Worker | null = null;
  let status: ModelStatus = { state: "idle", progress: 0 };
  const listeners = new Set<() => void>();
  const pending = new Map<number, { resolve: (b: AudioBuffer) => void; reject: (e: Error) => void }>();
  let nextId = 1;

  const set = (s: ModelStatus) => {
    status = s;
    listeners.forEach((l) => l());
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };

  return {
    load() {
      if (worker || typeof Worker === "undefined") return;
      try {
        worker = new Worker(new URL("./tts.worker.ts", import.meta.url), { type: "module" });
      } catch {
        set({ state: "failed", progress: 0 });
        return;
      }
      set({ state: "loading", progress: 0 });
      worker.onmessage = (e: MessageEvent) => {
        const m = e.data as
          | { type: "progress"; loaded: number; total: number }
          | { type: "ready"; device: "webgpu" | "wasm" }
          | { type: "failed" }
          | { type: "audio"; id: number; samples: Float32Array; rate: number }
          | { type: "speak_error"; id: number };
        if (m.type === "progress") set({ state: "loading", progress: m.total ? Math.min(0.99, m.loaded / m.total) : 0 });
        else if (m.type === "ready") set({ state: "ready", progress: 1, device: m.device });
        else if (m.type === "failed") set({ state: "failed", progress: 0 });
        else if (m.type === "audio" || m.type === "speak_error") {
          const p = pending.get(m.id);
          pending.delete(m.id);
          if (!p) return;
          if (m.type === "speak_error") p.reject(new Error("kokoro failed"));
          else {
            try {
              p.resolve(engine.fromSamples(m.samples, m.rate));
            } catch (err) {
              p.reject(err as Error);
            }
          }
        }
      };
      worker.onerror = () => set({ state: "failed", progress: 0 });
      const { repo, webgpuDtype, wasmDtype } = VOICE_CONFIG.model;
      worker.postMessage({ type: "load", repo, webgpuDtype, wasmDtype, voice: VOICE_CONFIG.voice, speed: VOICE_CONFIG.speed, slowSpeed: VOICE_CONFIG.slowSpeed });
    },
    status: () => status,
    subscribe,
    ready: () => status.state === "ready",
    whenReady(ms) {
      if (status.state === "ready") return Promise.resolve(true);
      if (status.state === "failed" || status.state === "idle") return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const t = setTimeout(() => {
          off();
          resolve(false);
        }, ms);
        const off = subscribe(() => {
          if (status.state === "ready" || status.state === "failed") {
            clearTimeout(t);
            off();
            resolve(status.state === "ready");
          }
        });
      });
    },
    synth(text, o, signal) {
      if (!worker || status.state !== "ready") return Promise.reject(new Error("kokoro not ready"));
      const id = nextId++;
      const w = worker;
      return new Promise<AudioBuffer>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        signal.addEventListener(
          "abort",
          () => {
            if (pending.delete(id)) {
              w.postMessage({ type: "cancel", id });
              reject(new Error("aborted"));
            }
          },
          { once: true },
        );
        w.postMessage({ type: "speak", id, text, slow: !!o.slow });
      });
    },
    dispose() {
      worker?.terminate();
      worker = null;
      pending.forEach((p) => p.reject(new Error("disposed")));
      pending.clear();
    },
  };
}
