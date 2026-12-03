// Voice tuning values (phase 8), in one place. Used by the interview page (client), the answer-audio
// route (server) and `npm run voice:build` (Node, via type stripping), so this file has NO IMPORTS.
//
// Turn-taking is generous on purpose: pauses are never penalized, so the answer only ends after a
// long silence, when the candidate taps "I'm done", or at the maximum length.

export const VOICE_CONFIG = {
  /** Silence after speech that ends the answer. */
  endSilenceMs: 3000,
  /** Longest answer; at this length the audio is submitted as a normal answer. */
  maxAnswerMs: 180_000,
  /** Largest audio upload (Vercel's request body limit is 4.5 MB). */
  maxUploadBytes: 4 * 1024 * 1024,
  /** Shortest clip worth transcribing. Shorter clips count as an empty answer. */
  minClipMs: 1000,
  /** Peak mic level (0..1) below which a clip counts as silent. */
  minPeakLevel: 0.02,
  /** MediaRecorder bitrate: 180 s of speech is ~720 KB. */
  audioBitsPerSecond: 32_000,

  /** Kokoro voice and speed (clips and in-browser synthesis). */
  voice: "af_heart",
  speed: 1.0,

  /** Mic level (0..1, smoothed RMS) that counts as speech, and how long it must last. */
  speechLevel: 0.06,
  minSpeechMs: 160,
  /** Below this level for noSignalMs while listening: "we can't hear you". */
  signalLevel: 0.003,
  noSignalMs: 6000,
  /** No speech this long after the mic opened: the interviewer asks "Are you still there?" once. */
  stillThereMs: 45_000,
  /** No speech at all this long: the recorder is restarted silently (keeps uploads small). */
  idleRestartMs: 120_000,
  /** Barge-in: the candidate talks over the interviewer (mic level, sustained). */
  bargeInLevel: 0.14,
  bargeInMs: 350,
  /** The stage keeps "speaking" this long after a sentence ends (no flicker between sentences). */
  playingHoldMs: 350,
  /** Kokoro slower than this for the first sentence of a message: that message uses the basic voice. */
  kokoroFirstMs: 6000,
  /** Server keep-alive while the candidate is speaking (matches typing mode). */
  keepAliveMs: 2 * 60_000,

  /** Groq speech-to-text guards against Whisper inventing text on silence. */
  stt: {
    language: "en",
    temperature: 0,
    /** A segment is dropped when no_speech_prob is at least this... */
    maxNoSpeechProb: 0.6,
    /** ...or avg_logprob is at most this... */
    minAvgLogprob: -1.2,
    /** ...or it repeats itself (compression_ratio above this). */
    maxCompressionRatio: 2.6,
    /** Whisper prompt: the candidate's stack terms, sanitized, at most this many characters. */
    promptMaxChars: 200,
    /** Server retries on 429 / 5xx / network, with backoff (first try + this many). */
    retries: 2,
    retryBaseMs: 700,
    timeoutMs: 30_000,
  },

  /** In-browser Kokoro (kokoro-js in a Web Worker). Weights come from the official Hugging Face repo. */
  model: {
    repo: "onnx-community/Kokoro-82M-v1.0-ONNX",
    /** WebGPU needs full precision (kokoro-js guidance); WASM uses the 8-bit model (~86 MB). */
    webgpuDtype: "fp32",
    wasmDtype: "q8",
  },

  /** Pre-generated clips (`npm run voice:build`). */
  clips: {
    dir: "/voice",
    manifest: "/voice/manifest.json",
  },
} as const;

export type VoiceConfig = typeof VOICE_CONFIG;

/** Audio types the answer-audio route accepts (base type, before any ";codecs=" parameter). */
export const AUDIO_CONTENT_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"] as const;
