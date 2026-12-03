// Web Worker: Kokoro (kokoro-js, ONNX) in the browser for interviewer lines that have no clip
// (follow-ups written by the interviewer model). Loaded only on the interview page, only in voice mode.
// Weights come from the official Hugging Face repo and are cached by the browser (Cache API).
// WebGPU when an adapter is available, otherwise WASM with the 8-bit model.
import { KokoroTTS } from "kokoro-js";

type LoadMsg = { type: "load"; repo: string; webgpuDtype: string; wasmDtype: string; voice: string; speed: number };
type SpeakMsg = { type: "speak"; id: number; text: string };
type InMsg = LoadMsg | SpeakMsg;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

let tts: KokoroTTS | null = null;
let voice = "af_heart";
let speed = 1;
let queue: Promise<void> = Promise.resolve();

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
      post({ type: "ready", device: t.device });
      return;
    } catch {
      files.clear();
    }
  }
  post({ type: "failed" });
}

async function speak(msg: SpeakMsg) {
  if (!tts) {
    post({ type: "speak_error", id: msg.id });
    return;
  }
  try {
    const audio = await tts.generate(msg.text, { voice: voice as never, speed });
    const samples = audio.audio as Float32Array;
    post({ type: "audio", id: msg.id, samples, rate: audio.sampling_rate }, [samples.buffer]);
  } catch {
    post({ type: "speak_error", id: msg.id });
  }
}

self.onmessage = (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  if (msg.type === "load") void load(msg);
  // Generation is serial: the first sentence is ready first, the rest follow in order.
  else if (msg.type === "speak") queue = queue.then(() => speak(msg));
};
