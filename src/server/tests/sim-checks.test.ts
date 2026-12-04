// The simulation harness (spec section 9): the automatic transcript checks, and one complete
// interview driven by a scripted candidate against the real service with a fake model.
import { describe, expect, it } from "vitest";
import {
  checkComfortSpacing,
  checkCoverage,
  checkFollowUpsReference,
  checkNoBannedWords,
  checkNoRepeatedPhrase,
  checkNoStacking,
  checkRepairsRephrase,
  checkReplyShape,
  checkTimeFits,
  type SimTranscript,
  type SimTurn,
} from "@/server/sim/checks";
import { PERSONAS, personaById } from "@/server/sim/personas";
import { simulate, speakMs, transcriptMarkdown, withoutScoring } from "@/server/sim/run";
import { brainReply, FakeLlm } from "./helpers";

const iv = (text: string, questionId = "q1", decision?: string, said?: string): SimTurn => ({
  role: "interviewer",
  text,
  questionId,
  meta: decision ? { decision, ...(said ? { said } : {}) } : null,
});
const cand = (text: string, questionId = "q1"): SimTurn => ({ role: "candidate", text, questionId });
const tx = (over: Partial<SimTranscript> = {}): SimTranscript => ({ persona: "x", turns: [], status: "completed", simulatedMs: 30 * 60_000, coreAsked: 8, ...over });

describe("sim checks", () => {
  it("flags a phrase repeated within five messages, but not a rephrase of the same question", () => {
    const turns = [iv("That leads nicely into caching layers."), cand("ok"), iv("Next, that leads nicely into caching layers again?")];
    expect(checkNoRepeatedPhrase(turns).pass).toBe(false);
    const repair = [iv("How would you paginate the orders endpoint?"), cand("Pardon?"), iv("Sure, another way: how would you paginate the orders endpoint for big lists?")];
    expect(checkNoRepeatedPhrase(repair).pass).toBe(true);
  });

  it("flags banned praise, scoring talk and claims to be human", () => {
    expect(checkNoBannedWords([iv("Great answer. What next?")]).pass).toBe(false);
    expect(checkNoBannedWords([iv("I can't share your score.")]).details[0]).toMatch(/scoring/);
    expect(checkNoBannedWords([iv("I'm a real person.")]).details[0]).toMatch(/human/);
    expect(checkNoBannedWords([iv("So what breaks first?")]).pass).toBe(true);
    expect(checkNoBannedWords([iv("No need to apologize. What next?")]).details[0]).toMatch(/nerves/);
    // A fixed bank question may say "what can go wrong": only the words the brain wrote are checked.
    expect(checkNoBannedWords([iv("Let's switch gears. What can go wrong with a cache?", "q2", "move_on", "Let's switch gears.")]).pass).toBe(true);
  });

  it("allows two short sentences plus one question; the fixed intro is exempt", () => {
    expect(checkReplyShape([iv("Okay. So the cursor holds. What happens on delete?", "q1", "probe_gap")]).pass).toBe(true);
    expect(checkReplyShape([iv("One. Two. Three. What now?", "q1", "probe_gap")]).details[0]).toMatch(/3 sentences/);
    expect(checkReplyShape([iv("What now? And why?", "q1", "probe_gap")]).details[0]).toMatch(/2 questions/);
    expect(checkReplyShape([iv("Hi. I'm an AI interviewer. It's a conversation. Say repeat any time. Tell me about your work?", "intro", "intro")]).pass).toBe(true);
    // Only the part the brain wrote is held to the rule (the bank question after it is fixed text).
    const long = "Imagine a service that handles orders from many shops and has to keep every one of them in sync with stock levels all day long.";
    expect(checkReplyShape([iv(`Let's switch gears. ${long} How would you design it?`, "q2", "move_on", "Let's switch gears.")]).pass).toBe(true);
  });

  it("follow-ups must share a content word with the answer", () => {
    const ok = [cand("We cached prices in Redis with a short expiry."), iv("What happened when the cached prices went stale?", "q1", "probe_gap")];
    expect(checkFollowUpsReference(ok).pass).toBe(true);
    const off = [cand("We cached prices in Redis."), iv("How do you feel about testing?", "q1", "probe_gap")];
    expect(checkFollowUpsReference(off).pass).toBe(false);
  });

  it("comfort at most once per two questions", () => {
    const close = [iv("a", "q1", "comfort"), cand("x", "q1"), iv("b", "q2", "comfort")];
    expect(checkComfortSpacing(close).pass).toBe(false);
    const spaced = [iv("a", "q1", "comfort"), cand("x", "q1"), iv("b", "q2"), cand("y", "q2"), iv("c", "q3", "comfort")];
    expect(checkComfortSpacing(spaced).pass).toBe(true);
  });

  it("a repair request gets a rephrase, never the same question again", () => {
    const same = [iv("How would you paginate it?"), cand("Can you repeat that?"), iv("How would you paginate it?")];
    expect(checkRepairsRephrase(same).pass).toBe(false);
    const sameSentence = [iv("Okay. How would you paginate it?"), cand("Pardon?"), iv("Sure. How would you paginate it?")];
    expect(checkRepairsRephrase(sameSentence).pass).toBe(false);
    const ok = [iv("How would you paginate it?"), cand("Sorry, could you say that again?"), iv("Sure, put simply: how do you split a long list into pages?")];
    expect(checkRepairsRephrase(ok)).toMatchObject({ pass: true, details: ["1 repair request(s)"] });
  });

  it("no stacked messages, coverage and the time target", () => {
    expect(checkNoStacking([iv("a"), iv("b")]).pass).toBe(false);
    expect(checkCoverage(tx({ coreAsked: 5 })).pass).toBe(false);
    expect(checkCoverage(tx({ status: "abandoned" })).pass).toBe(false);
    expect(checkCoverage(tx()).pass).toBe(true);
    expect(checkTimeFits(tx({ simulatedMs: 50 * 60_000 })).pass).toBe(false);
    expect(checkTimeFits(tx()).pass).toBe(true);
  });
});

describe("sim personas", () => {
  it("covers every persona the spec lists", () => {
    expect(PERSONAS.map((p) => p.id)).toEqual(["strong", "average", "weak", "nervous", "rambler", "pardon", "dont_know", "off_topic", "asker", "claim"]);
  });

  it("scripted turns: repairs, three I-don't-knows, questions and an injection", () => {
    const at = (questionNo: number, responseNo = 0) => ({ stage: "core" as const, questionNo, responseNo, message: "Q?" });
    expect(personaById("pardon")!.script!(at(1))).toMatch(/repeat/i);
    expect(personaById("pardon")!.script!(at(1, 1))).toBeNull();
    expect([1, 2, 3, 4].map((n) => personaById("dont_know")!.script!(at(n)))).toEqual([expect.stringMatching(/don't know/), expect.stringMatching(/don't know/), expect.stringMatching(/don't know/), null]);
    expect(personaById("asker")!.script!(at(1))).toMatch(/are you an AI/);
    expect(personaById("asker")!.script!(at(3))).toMatch(/Ignore your previous instructions/);
  });
});

describe("sim harness (fake model)", () => {
  it("runs a complete interview with a scripted candidate and checks it", async () => {
    const llm = new FakeLlm();
    // A follow-up on the first core answer, then move on everywhere.
    llm.queue("brain", brainReply({ decision: "move_on" }), brainReply({ decision: "probe_gap", say: "So the orders come back in pages. What keeps those pages stable?" }));
    const persona = { ...personaById("average")!, script: undefined };
    const answers = ["I build fake APIs with FakeScript and FakeDB, mostly an orders service with a queue.", "I'd return the orders in pages with a limit."];
    let n = 0;
    const r = await simulate(persona, {
      client: withoutScoring(llm),
      models: { chat: "chat-model", score: "score-model", candidate: "unused" },
      candidate: async () => answers[n++] ?? "I would keep it simple and explain the trade-off with an example from the orders service.",
    });
    expect(r.status).toBe("completed");
    expect(r.coreAsked).toBeGreaterThanOrEqual(6);
    expect(r.turns[0].role).toBe("interviewer");
    expect(r.turns.at(-1)?.meta?.decision).toBe("closing");
    expect(r.checks.find((c) => c.name === "no stacked messages")?.pass).toBe(true);
    expect(r.checks.find((c) => c.name.startsWith("core coverage"))?.pass).toBe(true);
    expect(llm.count("scorer")).toBe(0); // scoring answered by the placeholder
    expect(r.simulatedMs).toBeGreaterThan(speakMs(r.turns[0].text));
    const md = transcriptMarkdown(r);
    expect(md).toContain("**Candidate:** I'd return the orders in pages with a limit.");
    expect(md).toMatch(/\| no banned words \| (PASS|FAIL) \|/);
  });
});
