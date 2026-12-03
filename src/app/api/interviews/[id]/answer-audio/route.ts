// POST /api/interviews/:id/answer-audio: a spoken answer (multipart: audio, idempotencyKey, signals,
// inputMode "voice"). It is transcribed on the server and handled exactly like a typed answer; the
// response is the same as POST .../answer (only the interviewer's message and progress). The transcript
// is never returned and the audio is never stored.
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { LIMITERS } from "@/server/rate-limit";
import { readAudioForm, submitAudioAnswer } from "@/server/voice/answer-audio";
import { getStt } from "@/server/voice/stt-env";

export async function POST(req: Request, ctx: RouteContext<"/api/interviews/[id]/answer-audio">) {
  return candidateRoute("interviews.answer_audio", LIMITERS.answerAudio, async (deps, user) => {
    const id = parseInterviewId((await ctx.params).id);
    const input = await readAudioForm(req);
    return submitAudioAnswer({ ...deps, stt: getStt }, user.id, id, input);
  });
}
