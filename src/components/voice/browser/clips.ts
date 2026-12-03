// Pre-generated clips (public/voice, `npm run voice:build`): manifest lookup by the sha256 of the
// normalized sentence, then fetch + decode (cached per page).
import { VOICE_CONFIG } from "@/lib/voice/config";
import { clipKey, type VoiceManifest } from "@/lib/voice/text";
import type { AudioEngine } from "./audio-engine";

export interface ClipSource {
  hasClip(sentence: string): Promise<boolean>;
  clip(sentence: string, signal: AbortSignal): Promise<AudioBuffer>;
  /** Fetch the manifest early (sound check). */
  preload(): Promise<void>;
}

export function createClipSource(engine: AudioEngine, fetcher: typeof fetch = fetch): ClipSource {
  let manifest: Promise<VoiceManifest | null> | null = null;
  const decoded = new Map<string, Promise<AudioBuffer>>();

  const load = () =>
    (manifest ??= fetcher(VOICE_CONFIG.clips.manifest, { cache: "force-cache" })
      .then((r) => (r.ok ? (r.json() as Promise<VoiceManifest>) : null))
      .catch(() => null));

  return {
    async preload() {
      await load();
    },
    async hasClip(sentence) {
      const m = await load();
      return !!m?.clips[await clipKey(sentence)];
    },
    async clip(sentence, signal) {
      const m = await load();
      const entry = m?.clips[await clipKey(sentence)];
      if (!entry) throw new Error("no clip");
      let p = decoded.get(entry.file);
      if (!p) {
        p = fetcher(`${VOICE_CONFIG.clips.dir}/${entry.file}`, { signal, cache: "force-cache" })
          .then((r) => {
            if (!r.ok) throw new Error("clip fetch failed");
            return r.arrayBuffer();
          })
          .then((data) => engine.decode(data));
        p.catch(() => decoded.delete(entry.file));
        decoded.set(entry.file, p);
      }
      return p;
    },
  };
}
