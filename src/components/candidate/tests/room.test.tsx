// @vitest-environment happy-dom
// The live interview room (real logic, mocked network): it never renders a history list or any
// score / flag / signal / rubric text, even if an API response carried admin-only data, and the
// answer button locks after one click (one POST, one idempotency key).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_HIDDEN, FIXTURE_INTRO, FIXTURE_QUESTION, HIDDEN_STRINGS } from "../fixtures";
import { InterviewRoomView, type RoomNotice, type RoomPhase } from "../room-view";
import { EndScreen } from "../end-screen";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Words a candidate must never see in the room. */
const FORBIDDEN = /\b(score|scores|scored|flag|flags|signal|signals|rubric|transcript|follow-up|follow up|timer|countdown|seconds|minutes left|incorrect|wrong)\b/i;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  sessionStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
  router.push.mockReset();
  router.replace.mockReset();
});

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function mountRoom(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(fetchImpl);
  vi.stubGlobal("fetch", fetchMock);
  const { InterviewRoom } = await import("@/app/interview/interview-room");
  await act(async () => {
    root = createRoot(host);
    root.render(<InterviewRoom />);
  });
  await flush(10);
  return fetchMock;
}

function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Visible lists (the progress dots are aria-hidden and do not count). */
const visibleLists = () => [...host.querySelectorAll("ol, ul")].filter((l) => !l.closest("[aria-hidden=true]")).length;

describe("interview room: nothing hidden leaks to the candidate", () => {
  it("renders only the current message, even when the API response carries admin-only data", async () => {
    await mountRoom(async (url) => (url === "/api/interviews/current" ? json(200, { interview: { ...FIXTURE_QUESTION, ...FIXTURE_HIDDEN } }) : json(404, {})));
    const text = host.textContent ?? "";
    expect(text).toContain(FIXTURE_QUESTION.message);
    expect(text).toContain("Question 3 of 8");
    for (const s of HIDDEN_STRINGS) expect(text).not.toContain(s);
    expect(host.innerHTML).not.toContain("HIDDEN-");
    expect(text).not.toMatch(FORBIDDEN);
    expect(visibleLists()).toBe(0);
  });

  it("no state of the room view shows a history list, scores, flags, signals, rubric or a timer", () => {
    const phases: RoomPhase[] = ["loading", "ready", "sending", "received"];
    const notices: RoomNotice[] = [null, "retrying", "failed", "moved_on", "load_failed"];
    for (const phase of phases) {
      for (const notice of notices) {
        const html = renderToStaticMarkup(
          <InterviewRoomView phase={phase} message={FIXTURE_INTRO.message} progress={{ current: 2, total: 8 }} text="my draft" notice={notice} onTextChange={() => {}} onSubmit={() => {}} />,
        );
        const visible = html.replace(/<[^>]+>/g, " ");
        expect(visible, `${phase}/${notice}`).not.toMatch(FORBIDDEN);
        expect(html).not.toMatch(/<ul|<ol(?![^>]*aria-hidden)/);
        // No red or error styling anywhere in the room.
        expect(html).not.toMatch(/red-|text-error|bg-error|aria-invalid/);
      }
    }
  });

  it("the ended and done screens show no result or score", () => {
    for (const kind of ["ended", "done"] as const) {
      const visible = renderToStaticMarkup(<EndScreen kind={kind} />).replace(/<[^>]+>/g, " ");
      expect(visible).not.toMatch(/\b(score|scored|result|results|passed|failed|rating|grade|percent)\b|%|\d+\s*(\/|out of)\s*\d+/i);
    }
  });
});

describe("interview room: answer button", () => {
  it("locks after one click and sends exactly one answer, with one idempotency key", async () => {
    let release!: (r: Response) => void;
    const answer = new Promise<Response>((r) => (release = r));
    const fetchMock = await mountRoom(async (url, init) => {
      if (url === "/api/interviews/current") return json(200, { interview: FIXTURE_QUESTION });
      if (init?.method === "POST") return answer;
      return json(404, {});
    });

    const box = host.querySelector<HTMLTextAreaElement>("#answer")!;
    const button = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
    type(box, "I would start with a trace from a real phone.");
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.click();
      button.click();
      button.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(button.disabled).toBe(true);
    expect(box.disabled).toBe(true);
    expect(box.value).toBe(""); // the box clears on submit; the answer is held for retries
    expect(host.textContent).toContain("Got it");
    const body = JSON.parse(String(posts[0][1]!.body));
    expect(body.text).toBe("I would start with a trace from a real phone.");
    expect(typeof body.idempotencyKey).toBe("string");

    await act(async () => release(json(200, { ...FIXTURE_QUESTION, message: "Thanks. What would you look at next?" })));
    await flush(800);
    expect(host.textContent).toContain("What would you look at next?");
    expect(button.disabled).toBe(false);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("keeps the answer after a failed send and retries with the same idempotency key", async () => {
    let calls = 0;
    const fetchMock = await mountRoom(async (url, init) => {
      if (url === "/api/interviews/current") return json(200, { interview: FIXTURE_QUESTION });
      if (init?.method === "POST") return ++calls === 1 ? json(500, { title: "Server error" }) : json(200, { ...FIXTURE_QUESTION, message: "Next one." });
      return json(404, {});
    });
    const box = host.querySelector<HTMLTextAreaElement>("#answer")!;
    const button = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
    type(box, "Draft that must survive.");
    await act(async () => button.click());
    await flush(10);
    expect(box.value).toBe("Draft that must survive.");
    expect(host.textContent).toContain("Your answer is still here");
    expect(host.innerHTML).not.toMatch(/red-|text-error/);
    await act(async () => button.click());
    await flush(800);
    const keys = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init!.body)).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });
});
