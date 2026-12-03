import { listTracks } from "@/ai-screening";

/** Tracks offered on /start: enabled tracks only. DSA is disabled in the bank; the id check is a second guard. */
export function startTracks() {
  return listTracks()
    .filter((t) => t.id !== "dsa")
    .map((t) => ({ id: t.id, title: t.title, description: t.description }));
}
