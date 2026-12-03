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
  synth(text: string, signal: AbortSignal): Promise<AudioBuffer>;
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
      worker.postMessage({ type: "load", repo, webgpuDtype, wasmDtype, voice: VOICE_CONFIG.voice, speed: VOICE_CONFIG.speed });
    },
    status: () => status,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    ready: () => status.state === "ready",
    synth(text, signal) {
      if (!worker || status.state !== "ready") return Promise.reject(new Error("kokoro not ready"));
      const id = nextId++;
      return new Promise<AudioBuffer>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        signal.addEventListener("abort", () => {
          if (pending.delete(id)) reject(new Error("aborted"));
        }, { once: true });
        worker!.postMessage({ type: "speak", id, text });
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
