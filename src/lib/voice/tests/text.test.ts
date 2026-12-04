// Sentence splitting, normalization, clip keys and manifest coverage. Fake data only.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadBank } from "@/ai-screening";
import * as messages from "@/server/interview/messages";
import { VOICE_CONFIG } from "../config";
import { BACKCHANNELS, JUMP_IN_LINE, ON_SCREEN_LINE, SOUND_CHECK_LINE, STILL_THERE_LINE, TAKE_YOUR_TIME_LINE, VOICE_PHRASES } from "../phrases";
import { MAX_SEGMENT_CHARS, clipKey, findClip, normalizeSentence, splitSentences, type VoiceManifest } from "../text";

describe("splitSentences", () => {
  it("splits on sentence ends and paragraphs", () => {
    expect(splitSentences("Thank you.\n\nNext question: How would you cache this? Why?")).toEqual([
      "Thank you.",
      "Next question:",
      "How would you cache this?",
      "Why?",
    ]);
  });

  it("splits short lead-in labels but not long colon clauses", () => {
    expect(splitSentences("Whenever you're ready: Tell me about it.")).toEqual(["Whenever you're ready:", "Tell me about it."]);
    expect(splitSentences("Could you tell me about something you built recently: what it does?")).toEqual([
      "Could you tell me about something you built recently: what it does?",
    ]);
  });

  it("does not split after common abbreviations or inside numbers", () => {
    expect(splitSentences("Use a queue, e.g. Redis or SQS, for this. Then retry.")).toEqual(["Use a queue, e.g. Redis or SQS, for this.", "Then retry."]);
    expect(splitSentences("Version 2.5 shipped in 2024. It was faster.")).toEqual(["Version 2.5 shipped in 2024.", "It was faster."]);
    expect(splitSentences("Compare REST vs. GraphQL here.")).toEqual(["Compare REST vs. GraphQL here."]);
  });

  it("splits very long sentences at a comma near the middle", () => {
    const long = `${"word ".repeat(30).trim()}, ${"other ".repeat(30).trim()}, ${"third ".repeat(5).trim()}.`;
    const parts = splitSentences(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= MAX_SEGMENT_CHARS)).toBe(true);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(long);
  });

  it("drops empty and punctuation-only pieces", () => {
    expect(splitSentences("  \n\n ... \n")).toEqual([]);
    expect(splitSentences("")).toEqual([]);
  });
});

describe("normalizeSentence and clipKey", () => {
  it("ignores case, curly quotes, spacing and trailing full stops, but keeps a question mark", () => {
    expect(normalizeSentence("  Let’s   get into   the questions.  ")).toBe("let's get into the questions");
    expect(normalizeSentence("Next question:")).toBe("next question");
    expect(normalizeSentence("Are you still there?")).toBe("are you still there?");
    expect(normalizeSentence("Thanks…")).toBe("thanks");
  });

  it("is the sha256 of the normalized sentence", async () => {
    const expected = createHash("sha256").update("let's get into the questions").digest("hex");
    expect(await clipKey("Let’s get into the  questions.")).toBe(expected);
    expect(await clipKey("Let's get into the questions")).toBe(expected);
    expect(await clipKey("Let's get into the questions?")).not.toBe(expected);
  });

  it("findClip looks a sentence up by its normalized hash", async () => {
    const manifest = { clips: { [await clipKey("Thank you.")]: { file: "a.mp3", ms: 500 } } };
    expect(await findClip(manifest, "thank you")).toEqual({ file: "a.mp3", ms: 500 });
    expect(await findClip(manifest, "Thank you, really.")).toBeNull();
    expect(await findClip(null, "Thank you.")).toBeNull();
  });
});

describe("voice config", () => {
  it("holds the agreed tuning values (adaptive end of turn, no fixed 3 s timeout)", () => {
    expect("endSilenceMs" in VOICE_CONFIG).toBe(false);
    expect(VOICE_CONFIG.turn.baseEndMs).toBe(1200);
    expect(VOICE_CONFIG.turn.trailingEndMs).toBe(3500);
    expect(VOICE_CONFIG.interruptFadeMs).toBe(50);
    expect(VOICE_CONFIG.bargeInMs).toBeLessThanOrEqual(200);
    expect(VOICE_CONFIG.maxAnswerMs).toBe(180_000);
    expect(VOICE_CONFIG.maxUploadBytes).toBe(4 * 1024 * 1024);
    expect(VOICE_CONFIG.voice).toBe("af_heart");
    expect(VOICE_CONFIG.speed).toBe(1.0);
  });
});

describe("pre-generated clips (public/voice/manifest.json)", () => {
  const file = path.join(process.cwd(), "public", "voice", "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as VoiceManifest;

  const covered = async (text: string) => {
    for (const s of splitSentences(text)) {
      const clip = await findClip(manifest, s);
      if (!clip) return `missing clip: "${s}"`;
      if (!existsSync(path.join(process.cwd(), "public", "voice", clip.file))) return `missing file: ${clip.file}`;
    }
    return "ok";
  };

  it("was generated with af_heart at speed 1.0 from the official Kokoro repo", () => {
    expect(manifest.voice).toBe("af_heart");
    expect(manifest.speed).toBe(1);
    expect(manifest.model).toBe("onnx-community/Kokoro-82M-v1.0-ONNX");
  });

  it("covers every fixed interviewer message (run `npm run voice:build` after editing messages.ts)", async () => {
    const texts = [
      messages.INTRO_TEXT,
      messages.INTRO_FOLLOWUP_TEXT,
      messages.CLOSING_TEXT,
      messages.ENDED_TEXT,
      messages.closingMessage(),
      ...messages.ACKS.map((_, i) => messages.nextQuestionMessage(i, "")),
      messages.coreStartMessage(""),
      messages.wrapUpMessage(""),
      messages.repeatMessage(""),
      messages.momentMessage(""),
      messages.reaskMessage(""),
      messages.followUpFallbackMessage(""),
      messages.clarifyFallbackMessage(),
      ...messages.BRIDGES,
      messages.CORE_START_BRIDGE,
      ...messages.WRAP_UP_BRIDGES,
      messages.CANDIDATE_QUESTIONS_TEXT,
      messages.ANYTHING_ELSE_TEXT,
      messages.HIRING_TEAM_TEXT,
      messages.MOMENT_TEXT,
      ...messages.DIDNT_CATCH,
      ...messages.REPHRASE_OPENERS,
      messages.CLARIFY_FALLBACK_TEXT,
      messages.BOUNDARY_TEXT,
      messages.BOUNDARY_END_TEXT,
      messages.PAUSE_END_TEXT,
      messages.typedEmptyMessage(""),
    ];
    for (const t of texts) expect(await covered(t), t).toBe("ok");
  });

  it("covers the voice lines (sound check, backchannels, take your time, still with me, jump in, fallback line)", async () => {
    for (const t of VOICE_PHRASES) expect(await covered(t), t).toBe("ok");
    expect(VOICE_PHRASES).toContain(SOUND_CHECK_LINE);
    expect(VOICE_PHRASES).toContain(STILL_THERE_LINE);
    for (const t of [TAKE_YOUR_TIME_LINE, JUMP_IN_LINE, ON_SCREEN_LINE]) expect(VOICE_PHRASES).toContain(t);
    expect(BACKCHANNELS.length).toBeGreaterThanOrEqual(8);
  });

  it("was loudness-normalized and silence-trimmed at build time", () => {
    const m = manifest as VoiceManifest & { processing?: string; speechText?: number };
    expect(m.processing).toMatch(/lufs-16-peak-1-fade8-trim-limit/);
  });

  it("covers every bank question (resume templates are filled per candidate, so they are skipped)", async () => {
    const bank = loadBank();
    let n = 0;
    for (const q of bank.questions) {
      if (q.text.includes("{{")) continue;
      n += 1;
      expect(await covered(q.text), q.id).toBe("ok");
    }
    expect(n).toBeGreaterThan(50);
  });

  it("a full next-question message is spoken entirely from clips", async () => {
    const q = loadBank().questions.find((x) => !x.text.includes("{{"))!;
    expect(await covered(messages.nextQuestionMessage(3, q.text))).toBe("ok");
  });
});
