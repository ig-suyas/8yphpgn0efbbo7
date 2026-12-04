// The browser's own speechSynthesis: used only when Kokoro can never load on this device, and then for
// the whole interview (one voice). Only a female English voice is used (closest to af_heart); with
// none, the interview runs in text mode instead. It cannot be routed through Web Audio, so the stage
// gets no audioLevel while it speaks.
import { pickFemaleVoice } from "../logic/voice-session";

export interface SynthSource {
  /** A female English voice exists (voices may load late: call again after `voiceschanged`). */
  available(): boolean;
  speak(sentence: string, o: { slow?: boolean }, signal: AbortSignal): Promise<void>;
}

function supported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

function pickVoice(): SpeechSynthesisVoice | null {
  if (!supported()) return null;
  return pickFemaleVoice(window.speechSynthesis.getVoices());
}

/** Wait (briefly) for the browser's voice list, which some browsers fill in after page load. */
export function loadBrowserVoices(ms = 1500): Promise<void> {
  if (!supported() || window.speechSynthesis.getVoices().length) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    window.speechSynthesis.addEventListener(
      "voiceschanged",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

export function createSynthSource(onPlaying?: (playing: boolean) => void): SynthSource {
  return {
    available: () => !!pickVoice(),
    speak(sentence, o, signal) {
      return new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const voice = pickVoice();
        if (!voice) return resolve();
        const synth = window.speechSynthesis;
        const u = new SpeechSynthesisUtterance(sentence);
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = o.slow ? 0.9 : 1;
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
