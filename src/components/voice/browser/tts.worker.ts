// Web Worker: Kokoro (kokoro-js, ONNX) in the browser for interviewer sentences that have no clip
// (lines written by the interviewer model). Loaded only on the interview page, only in voice mode.
// Weights come from the official Hugging Face repo and are cached by the browser (Cache API).
// WebGPU when an adapter is available, otherwise WASM with the 8-bit model.
//
// Every sentence gets the same treatment as the pre-generated clips: the text is cleaned up for speech
// (pronunciations, numbers), and the audio is trimmed, loudness-normalized and faded.
import { KokoroTTS } from "kokoro-js";
import { processSpeech } from "@/lib/voice/loudness";
import { speechText } from "@/lib/voice/speech-text";

type LoadMsg = { type: "load"; repo: string; webgpuDtype: string; wasmDtype: string; voice: string; speed: number; slowSpeed: number };
type SpeakMsg = { type: "speak"; id: number; text: string; slow?: boolean };
type CancelMsg = { type: "cancel"; id: number };
type InMsg = LoadMsg | SpeakMsg | CancelMsg;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

let tts: KokoroTTS | null = null;
let voice = "af_heart";
let speed = 1;
let slowSpeed = 0.9;
let queue: Promise<void> = Promise.resolve();
/** Requests cancelled before their turn in the queue (an interruption): never generated. */
const cancelled = new Set<number>();

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(msg: LoadMsg) {
  voice = msg.voice;
  speed = msg.speed;
  slowSpeed = msg.slowSpeed;
  const files = new Map<string, { loaded: number; total: number }>();
  let lastPost = 0;
  const progress_callback = (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== "progress" || !p.file || !p.total) return;
    files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
    const now = Date.now();
    if (now - lastPost < 150) return;
    lastPost = now;
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    post({ type: "progress", loaded, total });
  };
  const tries: { device: "webgpu" | "wasm"; dtype: string }[] = (await hasWebGPU())
    ? [{ device: "webgpu", dtype: msg.webgpuDtype }, { device: "wasm", dtype: msg.wasmDtype }]
    : [{ device: "wasm", dtype: msg.wasmDtype }];
  for (const t of tries) {
    try {
      tts = await KokoroTTS.from_pretrained(msg.repo, {
        dtype: t.dtype as "fp32" | "q8",
        device: t.device,
        progress_callback: progress_callback as never,
      });
      // Warm-up: the first generation compiles kernels / shaders. Do it now, not on the first sentence.
      try {
        await tts.generate("Okay.", { voice: voice as never, speed });
      } catch {
        /* a failed warm-up is not fatal */
      }
      post({ type: "ready", device: t.device });
      return;
    } catch {
      files.clear();
    }
  }
  post({ type: "failed" });
}

async function speak(msg: SpeakMsg) {
  if (cancelled.delete(msg.id)) return;
  if (!tts) {
    post({ type: "speak_error", id: msg.id });
    return;
  }
  try {
    const audio = await tts.generate(speechText(msg.text), { voice: voice as never, speed: msg.slow ? slowSpeed : speed });
    const samples = processSpeech(audio.audio as Float32Array, audio.sampling_rate);
    post({ type: "audio", id: msg.id, samples, rate: audio.sampling_rate }, [samples.buffer]);
  } catch {
    post({ type: "speak_error", id: msg.id });
  }
}

self.onmessage = (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  if (msg.type === "load") void load(msg);
  else if (msg.type === "cancel") cancelled.add(msg.id);
  // Generation is serial: the first sentence is ready first, the rest follow in order.
  else if (msg.type === "speak") queue = queue.then(() => speak(msg));
};
