// Interviewer prompt v2: gap-check notes, follow-up suggestions and candidate experience rules. Fake data only.
import { describe, expect, it } from "vitest";
import { MockLlmClient } from "../llm/mock";
import { nextTurn, quotesCandidate } from "../interviewer";
import { INTERVIEWER_PROMPT, INTERVIEWER_PROMPT_VERSION, buildInterviewerMessages } from "../prompts/interviewer";
import { PROMPTS } from "../prompts";
import { ANSWER, question, track, turns } from "./fixtures";

const reply = (action: string, message: string) => JSON.stringify({ action, message });
const base = { model: "chat-model", track, level: question.level, question };
const answered = () => turns(["interviewer", question.text], ["candidate", ANSWER]);

describe("interviewer prompt version and hash", () => {
  it("is version v2 with a stable sha256 hash", () => {
    expect(INTERVIEWER_PROMPT_VERSION).toBe("interviewer-v2");
    expect(INTERVIEWER_PROMPT.version).toBe("interviewer-v2");
    expect(INTERVIEWER_PROMPT.hash).toMatch(/^[a-f0-9]{64}$/);
    // Pinned: any change to the interviewer prompt text must bump the version and this hash.
    expect(INTERVIEWER_PROMPT.hash).toBe("65f294a49a81382b48303c450652b9a77f58e1d222ea2005de9ff960c0a4c06e");
  });

  it("every prompt has a distinct version and hash", () => {
    const all = Object.values(PROMPTS);
    expect(new Set(all.map((p) => p.version)).size).toBe(all.length);
    expect(new Set(all.map((p) => p.hash)).size).toBe(all.length);
  });

  it("system prompt carries the candidate rules", () => {
    const [system] = buildInterviewerMessages({
      track,
      level: "junior",
      questionText: question.text,
      followUpsLeft: 1,
      transcript: [],
      mode: "ask",
    });
    expect(system.content).toMatch(/Acknowledge answers neutrally/);
    expect(system.content).toMatch(/never use the word "actually"/);
    expect(system.content).toMatch(/Never quote, repeat or summarize/);
    expect(system.content).toMatch(/missed something/);
  });
});

describe("interviewer prompt content", () => {
  it("followUp mode gets the gap notes and bank suggestions but never rubric or key points", async () => {
    const llm = new MockLlmClient([reply("follow_up", "How would you order the results?")]);
    await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: { complete: false, missing: "sorting", angle: "how results are ordered" },
      followUpSuggestions: question.followUps,
      followUpsUsed: 0,
    });
    const sent = llm.calls[0].messages.map((m) => m.content).join("\n");
    expect(sent).toContain("Area not covered yet: sorting");
    expect(sent).toContain("Possible angle: how results are ordered");
    expect(sent).toContain(question.followUps[0]);
    expect(sent).not.toMatch(/RUBRIC_SECRET|KEYPOINT_SECRET/);
    for (const k of question.keyPoints) expect(sent).not.toContain(k);
    for (const r of question.rubric) expect(sent).not.toContain(r.description);
    expect(sent).not.toMatch(/rubric|key points|weight/i);
  });

  it("other modes carry no private notes", () => {
    for (const mode of ["intro", "ask", "followUpOrClose", "close"] as const) {
      const msgs = buildInterviewerMessages({
        track,
        level: "junior",
        questionText: question.text,
        followUpsLeft: 1,
        transcript: answered(),
        mode,
        notes: { complete: false, missing: "sorting", angle: "x", suggestions: ["FOLLOWUP_SECRET"] },
      });
      const all = msgs.map((m) => m.content).join("\n");
      expect(all).not.toContain("Private notes");
      expect(all).not.toContain("FOLLOWUP_SECRET");
    }
  });
});

describe("nextTurn with a gap check", () => {
  it("asks one follow-up when the probe says incomplete and follow-ups remain", async () => {
    const llm = new MockLlmClient([reply("close", "Thanks. How would you order the results?")]);
    const r = await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: { complete: false, missing: "sorting", angle: null },
      followUpsUsed: 0,
    });
    expect(r).toMatchObject({ action: "follow_up", done: false, followUpsUsed: 1, followUpsLeft: 1, fallback: false });
  });

  it("closes when the probe says complete", async () => {
    const llm = new MockLlmClient([reply("follow_up", "Thanks, let's move on.")]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: { complete: true, missing: null, angle: null } });
    expect(r).toMatchObject({ action: "close", done: true });
    expect(llm.calls[0].messages[1].content).toMatch(/Acknowledge briefly and neutrally/);
  });

  it("closes without regard to the probe when follow-ups are used up (explicit count)", async () => {
    const llm = new MockLlmClient([reply("follow_up", "Thank you.")]);
    const r = await nextTurn({
      ...base,
      llm,
      // A re-ask turn is in the transcript but is not a follow-up.
      transcript: turns(["interviewer", "Q"], ["candidate", "a"], ["interviewer", "Could you say more?"], ["candidate", ANSWER]),
      probe: { complete: false, missing: "sorting", angle: null },
      followUpsUsed: 2,
    });
    expect(r).toMatchObject({ action: "close", followUpsLeft: 0 });
  });

  it("explicit followUpsUsed ignores re-ask turns when counting", async () => {
    const llm = new MockLlmClient([reply("follow_up", "How would you order them?")]);
    const r = await nextTurn({
      ...base,
      llm,
      transcript: turns(["interviewer", "Q"], ["candidate", "ok"], ["interviewer", "Could you say more?"], ["candidate", ANSWER]),
      probe: { complete: false, missing: "sorting", angle: null },
      followUpsUsed: 0,
    });
    expect(r).toMatchObject({ action: "follow_up", followUpsUsed: 1, followUpsLeft: 1 });
  });

  it("falls back to the first bank suggestion when the follow-up output is invalid", async () => {
    const llm = new MockLlmClient(["nope", "still nope"]);
    const r = await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: { complete: false, missing: "sorting", angle: null },
      followUpSuggestions: ["How would you sort the list?"],
      followUpsUsed: 0,
    });
    expect(r).toMatchObject({ action: "follow_up", message: "How would you sort the list?", fallback: true });
  });
});

describe("candidate experience guard", () => {
  it.each(["That's wrong, but how would you sort?", "That is incorrect. Next?", "Actually, think about sorting."])(
    "replaces a message using a banned word: %s",
    async (bad) => {
      const llm = new MockLlmClient([reply("follow_up", bad)]);
      const r = await nextTurn({
        ...base,
        llm,
        transcript: answered(),
        probe: { complete: false, missing: "sorting", angle: null },
        followUpSuggestions: ["How would you sort the list?"],
        followUpsUsed: 0,
      });
      expect(r.message).not.toMatch(/wrong|incorrect|actually/i);
      expect(r).toMatchObject({ fallback: true, message: "How would you sort the list?" });
    },
  );

  it("replaces a message that quotes the candidate back", async () => {
    const llm = new MockLlmClient([
      reply("close", 'You said "the response returns the items plus a next cursor", thanks.'),
    ]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: { complete: true, missing: null, angle: null } });
    expect(r).toMatchObject({ action: "close", fallback: true, message: "Thank you. Let's move on." });
  });

  it("quotesCandidate needs a run of 8 words", () => {
    expect(quotesCandidate("How would you handle a limit and a cursor?", [ANSWER])).toBe(false);
    expect(quotesCandidate("So: expose get /orders with a limit and a cursor parameter.", [ANSWER])).toBe(true);
  });
});
