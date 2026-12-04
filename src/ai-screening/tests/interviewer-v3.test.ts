// Interviewer prompt v3: reacts to the answer, gap-check intent (clarify / simpler), profile and memory notes,
// candidate experience rules. Fake data only.
import { describe, expect, it } from "vitest";
import { MockLlmClient } from "../llm/mock";
import { nextTurn, quotesCandidate } from "../interviewer";
import { INTERVIEWER_PROMPT, INTERVIEWER_PROMPT_VERSION, buildInterviewerMessages } from "../prompts/interviewer";
import { PROMPTS } from "../prompts";
import type { ProbePlan } from "../probe";
import { ANSWER, question, track, turns } from "./fixtures";

const reply = (action: string, message: string) => JSON.stringify({ action, message });
const base = { model: "chat-model", track, level: question.level, question };
const answered = () => turns(["interviewer", question.text], ["candidate", ANSWER]);

describe("interviewer prompt version and hash", () => {
  it("is version v3 with a stable sha256 hash", () => {
    expect(INTERVIEWER_PROMPT_VERSION).toBe("interviewer-v3");
    expect(INTERVIEWER_PROMPT.version).toBe("interviewer-v3");
    expect(INTERVIEWER_PROMPT.hash).toMatch(/^[a-f0-9]{64}$/);
    // Pinned: any change to the interviewer prompt text must bump the version and this hash.
    expect(INTERVIEWER_PROMPT.hash).toBe("8d4f567cbc06dfb474e181dcfeb18acb10ab6417ff65a55c3cc7b3b42f177b11");
  });

  it("pins every prompt version and hash (a text change must bump the version)", () => {
    expect(Object.fromEntries(Object.entries(PROMPTS).map(([k, p]) => [k, `${p.version} ${p.hash}`]))).toEqual({
      interviewer: "interviewer-v3 8d4f567cbc06dfb474e181dcfeb18acb10ab6417ff65a55c3cc7b3b42f177b11",
      scorer: "scorer-v2 cb34ffc01489a4799d50db2591689b8820b6ad8b540a3822bca0ae099fba14b9",
      probe: "probe-v2 e883e271b7667cec02f9d6e9486bff76a27c54f7e9217c7bfe91701617acc7aa",
      resume: "resume-claims-v1 7f97bebcfb28c618a987d1bcdfd68b86a893833d690a6a9cc5f9135a98fa7d64",
      profile: "profile-v1 1c63b9f12bfe07ecca6ab31a2b030f7d86025403b498d962dd467a0883edd3f2",
      plan: "plan-v1 20402a123b8eadfc86888e8caef2d4b020b416c33b81ba06bb6d6868048d740c",
      memory: "memory-v1 fb0b264d38fb52fce53db22daaf606faed56dd75a7347c95939c52c5183eec17",
      brain: "brain-v1 499e3181f36931eea0d923473ca94d2d4bd3dc05f943c32ad25ef4cdfe61660f",
    });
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
    expect(system.content).toMatch(/Vary your acknowledgements/);
    expect(system.content).toMatch(/never use the word "actually"/);
    expect(system.content).toMatch(/Never read their words back verbatim/);
    expect(system.content).toMatch(/missed something/);
    expect(system.content).toMatch(/How would that behave when/);
    expect(system.content).toMatch(/at most 60 words/);
    expect(system.content).toMatch(/One question at a time/);
  });
});

describe("interviewer prompt content", () => {
  it("followUp mode gets the gap notes and bank suggestions but never rubric or key points", async () => {
    const llm = new MockLlmClient([reply("follow_up", "How would you order the results?")]);
    await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: { intent: "answer", complete: false, missing: "sorting", angle: "how results are ordered" },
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
        notes: { intent: "answer", complete: false, missing: "sorting", angle: "x", suggestions: ["FOLLOWUP_SECRET"] },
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
      probe: { intent: "answer", complete: false, missing: "sorting", angle: null },
      followUpsUsed: 0,
    });
    expect(r).toMatchObject({ action: "follow_up", done: false, followUpsUsed: 1, followUpsLeft: 1, fallback: false });
  });

  it("closes when the probe says complete", async () => {
    const llm = new MockLlmClient([reply("follow_up", "Thanks, let's move on.")]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: { intent: "answer", complete: true, missing: null, angle: null } });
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
      probe: { intent: "answer", complete: false, missing: "sorting", angle: null },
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
      probe: { intent: "answer", complete: false, missing: "sorting", angle: null },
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
      probe: { intent: "answer", complete: false, missing: "sorting", angle: null },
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
        probe: { intent: "answer", complete: false, missing: "sorting", angle: null },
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
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: { intent: "answer", complete: true, missing: null, angle: null } });
    expect(r).toMatchObject({ action: "close", fallback: true, message: "Thank you. Let's move on." });
  });

  it("quotesCandidate needs a run of 8 words", () => {
    expect(quotesCandidate("How would you handle a limit and a cursor?", [ANSWER])).toBe(false);
    expect(quotesCandidate("So: expose get /orders with a limit and a cursor parameter.", [ANSWER])).toBe(true);
  });
});

describe("interviewer v3: understanding and reacting", () => {
  const probe = (p: Partial<ProbePlan>): ProbePlan => ({ intent: "answer", complete: false, missing: null, angle: null, ...p });
  const profile = { stack: ["FakeStackLang", "FakeDB"], yearsExperience: 2, projects: ["a fake parcel tracker"], summary: "Builds fake demo apps." };

  it("receives the profile, memory notes, current-question transcript and gap check, all as data", async () => {
    const llm = new MockLlmClient([reply("follow_up", "How would that behave when two people edit the same order?")]);
    await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: probe({ missing: "concurrency", angle: "two writers" }),
      followUpsUsed: 0,
      profile,
      memoryNotes: ["MEMORY_NOTE_ONE: talked about fake caching", "MEMORY_NOTE_TWO: described a fake queue"],
    });
    const user = llm.calls[0].messages[1].content;
    expect(user).toContain("FakeStackLang");
    expect(user).toContain("a fake parcel tracker");
    expect(user).toContain("MEMORY_NOTE_ONE");
    expect(user).toContain("MEMORY_NOTE_TWO");
    expect(user).toContain(ANSWER);
    expect(user).toContain("Area not covered yet: concurrency");
    // Profile and notes sit inside the data delimiters (2 blocks: context + the answer).
    const ctx = user.slice(user.indexOf("Private context"), user.indexOf("Transcript for this question"));
    expect(ctx).toMatch(/<candidate_data>[\s\S]*MEMORY_NOTE_ONE[\s\S]*<\/candidate_data>/);
  });

  it("a question back -> clarify mode, action clarify, no follow-up used", async () => {
    const llm = new MockLlmClient([reply("follow_up", "Good question: assume a small team. Go ahead whenever you're ready.")]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: probe({ intent: "question" }), followUpsUsed: 1 });
    expect(r).toMatchObject({ action: "clarify", done: false, followUpsUsed: 1 });
    expect(llm.calls[0].messages[1].content).toMatch(/asked you something back/);
  });

  it("clarify still works when no follow-ups are left", async () => {
    const llm = new MockLlmClient([reply("clarify", "Any reasonable assumption is fine.")]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: probe({ intent: "question" }), followUpsUsed: 2 });
    expect(r.action).toBe("clarify");
  });

  it("\"I don't know\" -> simpler mode: acknowledge and offer one simpler angle", async () => {
    const llm = new MockLlmClient([reply("follow_up", "No problem. Think of a single fake order: where would you store it?")]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: probe({ intent: "dont_know", complete: true }), followUpsUsed: 0 });
    expect(r.action).toBe("follow_up");
    expect(llm.calls[0].messages[1].content).toMatch(/simpler or more concrete angle/);
  });

  it("replaces a message longer than 60 words", async () => {
    const long = Array(70).fill("word").join(" ") + "?";
    const llm = new MockLlmClient([reply("follow_up", long)]);
    const r = await nextTurn({
      ...base,
      llm,
      transcript: answered(),
      probe: probe({ missing: "x" }),
      followUpSuggestions: ["How would you test it?"],
      followUpsUsed: 0,
    });
    expect(r).toMatchObject({ fallback: true, message: "How would you test it?" });
  });

  it("clarify fallback is a fixed neutral message", async () => {
    const llm = new MockLlmClient(["bad", "still bad"]);
    const r = await nextTurn({ ...base, llm, transcript: answered(), probe: probe({ intent: "question" }), followUpsUsed: 0 });
    expect(r).toMatchObject({ action: "clarify", fallback: true });
    expect(r.message).toMatch(/reasonable assumption/);
  });
});
