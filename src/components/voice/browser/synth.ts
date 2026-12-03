// "Basic voice": the browser's own speechSynthesis, the last fallback. It cannot be routed through
// Web Audio, so the stage gets no audioLevel while it speaks (the mouth follows the text rhythm).

export interface SynthSource {
  available(): boolean;
  speak(sentence: string, signal: AbortSignal): Promise<void>;
}

function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const en = voices.filter((v) => /^en(-|_|$)/i.test(v.lang));
  return en.find((v) => v.default) ?? en.find((v) => /en-US/i.test(v.lang)) ?? en[0] ?? null;
}

export function createSynthSource(onPlaying?: (playing: boolean) => void): SynthSource {
  return {
    available: () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined",
    speak(sentence, signal) {
      return new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const synth = window.speechSynthesis;
        const u = new SpeechSynthesisUtterance(sentence);
        const voice = pickVoice();
        if (voice) u.voice = voice;
        u.lang = voice?.lang ?? "en-US";
        u.rate = 1;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          onPlaying?.(false);
          signal.removeEventListener("abort", cancel);
          clearTimeout(guard);
          resolve();
        };
        const cancel = () => {
          synth.cancel();
          finish();
        };
        u.onstart = () => onPlaying?.(true);
        u.onend = finish;
        u.onerror = finish;
        signal.addEventListener("abort", cancel, { once: true });
        // Some engines never fire onend; never hang the interview on it.
        const guard = setTimeout(finish, 2000 + sentence.length * 120);
        synth.speak(u);
      });
    },
  };
}
