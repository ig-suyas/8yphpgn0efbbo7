// POST /api/interviews/:id/answer-audio: a spoken answer (multipart: audio, idempotencyKey, signals,
// inputMode "voice"; for long answers also part / final / parts). Each piece is transcribed on the
// server; the finished answer is handled exactly like a typed answer, and the reply streams when the
// client asks for NDJSON. The transcript is never returned and the audio is never stored.
import { candidateAnswerRoute, parseInterviewId } from "@/server/interview/routes";
import { LIMITS, clientIp, enforceRateLimit } from "@/server/rate-limit";
import { audioMode, readAudioForm, submitAudioAnswer } from "@/server/voice/answer-audio";
import { getStt } from "@/server/voice/stt-env";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

export async function POST(req: Request, ctx: RouteContext<"/api/interviews/[id]/answer-audio">) {
  // Every request (chunks included) counts against the per-request limit before any work; whole
  // answers (single or final) also count against the stricter answer limit.
  return candidateAnswerRoute(req, "interviews.answer_audio", LIMITS.answerChunk, async (deps, user, onSentence) => {
    const id = parseInterviewId((await ctx.params).id);
    const input = await readAudioForm(req);
    if (audioMode(input) !== "chunk") {
      await enforceRateLimit(LIMITS.answerAudio, { user: user.id, ip: clientIp(req.headers) }, "interviews.answer_audio.answer");
    }
    return submitAudioAnswer({ ...deps, stt: getStt }, user.id, id, input, onSentence);
  });
}
