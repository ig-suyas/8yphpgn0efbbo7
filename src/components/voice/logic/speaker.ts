// The interviewer's speech pipeline, sentence by sentence. The sources are injected (browser adapters
// in ../browser, mocks in tests), so the fallback chain is pure logic:
//
//   1. a pre-generated clip (manifest hit for the normalized sentence)
//   2. Kokoro in the browser (Web Worker), when its model is loaded
//   3. the browser's own speechSynthesis ("basic voice")
//
// One voice per message: when some sentence has no clip and Kokoro is not ready, the whole message
// uses the basic voice, so a single message never switches voices halfway. A failure inside a
// sentence falls further down the chain for that sentence only. The first sentence starts playing
// while the next one is being prepared (lookahead).
import { splitSentences } from "@/lib/voice/text";

export type SpeechSource = "clip" | "kokoro" | "synth" | "skip";

export interface SpeechSources<B> {
  hasClip(sentence: string): Promise<boolean>;
  /** Fetch + decode a clip. Throws when it can't. */
  clip(sentence: string, signal: AbortSignal): Promise<B>;
  kokoro: { ready(): boolean; synth(sentence: string, signal: AbortSignal): Promise<B> } | null;
  synth: { available(): boolean; speak(sentence: string, signal: AbortSignal): Promise<void> } | null;
}

export interface SpeechPlayer<B> {
  /** Resolves when the buffer finished playing (or was stopped). */
  play(buffer: B, signal: AbortSignal): Promise<void>;
}

export type MessageVoice = "clips" | "kokoro" | "basic";

export interface SpeakOptions<B> {
  sources: SpeechSources<B>;
  player: SpeechPlayer<B>;
  signal: AbortSignal;
  /** The candidate chose "Continue with basic voice": never wait for Kokoro. */
  basicOnly?: boolean;
  /**
   * Kokoro on a slow device: when the first Kokoro sentence is not ready within this time (and nothing
   * has played yet), the whole message uses the basic voice instead of a long silence. 0 = wait.
   */
  kokoroFirstMs?: number;
  /** Sentences prepared ahead of the one playing. */
  lookahead?: number;
  /** Called as each sentence starts (index, sentence, source). */
  onSentence?: (index: number, sentence: string, source: SpeechSource) => void;
}

export interface SpeakResult {
  voice: MessageVoice;
  sources: SpeechSource[];
  stopped: boolean;
}

type Prepared<B> = { kind: "buffer"; buffer: B; source: "clip" | "kokoro" } | { kind: "synth" } | { kind: "skip" };

export function chooseVoice(hasClips: boolean[], kokoroReady: boolean, synthAvailable: boolean): MessageVoice {
  if (hasClips.every(Boolean)) return "clips";
  if (kokoroReady) return "kokoro";
  if (synthAvailable) return "basic";
  return "clips"; // nothing else can speak: play the clips there are, the rest stays text on screen
}

export async function speakMessage<B>(text: string, o: SpeakOptions<B>): Promise<SpeakResult> {
  const { sources, player, signal } = o;
  const sentences = splitSentences(text);
  const clips = await Promise.all(sentences.map((s) => sources.hasClip(s).catch(() => false)));
  const kokoroReady = !o.basicOnly && !!sources.kokoro?.ready();
  const synthOk = !!sources.synth?.available();
  let voice = chooseVoice(clips, kokoroReady, synthOk);
  const used: SpeechSource[] = [];

  async function prepare(i: number): Promise<Prepared<B>> {
    const s = sentences[i];
    if (voice !== "basic") {
      if (clips[i]) {
        try {
          return { kind: "buffer", buffer: await sources.clip(s, signal), source: "clip" };
        } catch {
          /* fall through */
        }
      }
      if (kokoroReady && sources.kokoro) {
        try {
          return { kind: "buffer", buffer: await sources.kokoro.synth(s, signal), source: "kokoro" };
        } catch {
          /* fall through */
        }
      }
    }
    return synthOk ? { kind: "synth" } : { kind: "skip" };
  }

  const prepared: Promise<Prepared<B>>[] = [];
  const ensure = (i: number) => {
    if (i < sentences.length) prepared[i] ??= prepare(i);
  };
  const lookahead = Math.max(0, o.lookahead ?? 1);

  // Before any sound: give Kokoro a time limit for the first sentence it has to make.
  const limit = o.kokoroFirstMs ?? 0;
  if (voice === "kokoro" && synthOk && limit > 0) {
    const k = clips.findIndex((c) => !c);
    ensure(0);
    ensure(k);
    if (!(await settlesWithin(Promise.all([prepared[0], prepared[k]]), limit))) {
      voice = "basic"; // read by prepare(): every sentence of this message now uses the basic voice
      prepared.length = 0;
    }
  }

  for (let i = 0; i < sentences.length; i++) {
    if (signal.aborted) return { voice, sources: used, stopped: true };
    ensure(i);
    for (let k = 1; k <= lookahead; k++) ensure(i + k);
    const p = await prepared[i];
    if (signal.aborted) return { voice, sources: used, stopped: true };
    const s = sentences[i];
    if (p.kind === "buffer") {
      o.onSentence?.(i, s, p.source);
      used.push(p.source);
      try {
        await player.play(p.buffer, signal);
        continue;
      } catch {
        if (signal.aborted) return { voice, sources: used, stopped: true };
        if (!synthOk) continue;
        used[used.length - 1] = "synth";
      }
    } else if (p.kind === "skip") {
      used.push("skip");
      continue;
    } else {
      o.onSentence?.(i, s, "synth");
      used.push("synth");
    }
    try {
      await sources.synth!.speak(s, signal);
    } catch {
      /* the text stays on screen; move on */
    }
  }
  return { voice, sources: used, stopped: signal.aborted };
}

/** true when the promise settles within ms (it is never rejected here: prepare() catches). */
function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    void p.then(() => {
      clearTimeout(t);
      resolve(true);
    });
  });
}
