// Voice tuning values (phase 8), in one place. Used by the interview page (client), the answer-audio
// route (server) and `npm run voice:build` (Node, via type stripping), so this file has NO IMPORTS.
//
// Turn-taking (phase 8b) is adaptive, like a person listening: about 1.2 s of silence ends a turn,
// longer after a dangling "and" / "so" / "um" or a very short answer to a big question, a little
// sooner after a clearly finished sentence. Pauses are never penalized and there is no "I'm done".

export const VOICE_CONFIG = {
  turn: {
    /** Silence after speech that ends a turn. */
    baseEndMs: 1200,
    /** ...after a clearly complete sentence (hint from the last chunk). */
    completeEndMs: 900,
    /** ...after a trailing "and", "so", "because", "um" or "...". */
    trailingEndMs: 3500,
    /** ...after a very short answer to a big question. */
    shortAnswerEndMs: 2500,
    /** Speech shorter than this counts as a very short answer. */
    shortAnswerSpeechMs: 4000,
    /** A question longer than this many words is a "big" question. */
    bigQuestionWords: 14,
    /** Wait this long (silence) for the last chunk's hint before deciding without it. */
    hintWaitMs: 1700,
    /** A pause this long cuts the recording into a chunk that is transcribed in the background. */
    chunkPauseMs: 700,
    /** No chunk shorter than this (speech time since the last cut). */
    minChunkMs: 3000,
    /** At most this many chunk cuts per minute (speech-to-text rate limits). */
    maxCutsPerMinute: 12,
    /** After the turn ends (backchannel playing), speech within this window takes the turn back. */
    graceMs: 450,
    /** No backchannel after less speech than this ("Yes." needs no "Mm-hm"). */
    backchannelMinSpeechMs: 2500,
    /** Silence before any speech: "Take your time." once, then "Still with me?" once. */
    takeYourTimeMs: 9000,
    stillWithMeMs: 25_000,
    /** After "give me a moment": wait this long quietly before checking in. */
    momentWaitMs: 60_000,
  },
  /** Longest answer; at this length the interviewer says "Let me jump in there." and moves on. */
  maxAnswerMs: 180_000,
  /** Largest audio upload (Vercel's request body limit is 4.5 MB). */
  maxUploadBytes: 4 * 1024 * 1024,
  /** Shortest clip worth transcribing. Shorter clips count as an empty answer. */
  minClipMs: 1000,
  /** Peak mic level (0..1) below which a clip counts as silent. */
  minPeakLevel: 0.02,
  /** MediaRecorder bitrate: 180 s of speech is ~720 KB. */
  audioBitsPerSecond: 32_000,

  /** Kokoro voice and speed (clips and in-browser synthesis). 1.0 measured ~207 wpm; 1.05 ~212 wpm. */
  voice: "af_heart",
  speed: 1.0,
  /** A rephrase after "can you repeat that?" is said a little slower. */
  slowSpeed: 0.9,
  /** Natural breath between two sentences of one reply (the audio itself is trimmed). */
  sentenceGapMs: 160,
  /** Fade when the interviewer is interrupted (never a hard cut). */
  interruptFadeMs: 50,
  /** A sentence Kokoro has not made by then is retried once; after that a fallback line is used. */
  kokoroWaitMs: 3000,

  /** Mic level (0..1, smoothed RMS) that counts as speech, and how long it must last. */
  speechLevel: 0.06,
  minSpeechMs: 160,
  /** Below this level for noSignalMs while listening: "we can't hear you". */
  signalLevel: 0.003,
  noSignalMs: 6000,
  /** Barge-in: the candidate talks over the interviewer (mic level, sustained, above the echo). */
  bargeInLevel: 0.12,
  bargeInMs: 150,
  /** While the interviewer plays, mic speech must exceed this share of its output level (echo gate). */
  echoShare: 0.6,
  /** The stage keeps "speaking" this long after a sentence ends (no flicker between sentences). */
  playingHoldMs: 350,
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
