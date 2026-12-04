// Every word on the landing page, in one place (plain module: server and client both read it).
// Rules: plain and specific; no "AI-powered", no exclamation marks, no lists or runs of three.

export const HERO = {
  title: "Every applicant gets a real first interview.",
  body: "An AI interviewer talks with each applicant for about half an hour, then your team reads a scored report built on what they actually said.",
  primary: "Try the interview",
  secondary: "See how it works",
};

export const HOW = {
  title: "How it works",
  chapters: [
    {
      id: "resume",
      label: "The resume goes in",
      body: "Applicants add their resume and pick the role. The interviewer reads it first and plans questions about the work they have actually done.",
    },
    {
      id: "conversation",
      label: "The conversation",
      body: "One question at a time, out loud or typed. It follows up on what the applicant just said and moves on once they have covered it.",
    },
    {
      id: "report",
      label: "The scored report",
      body: "Each answer is scored against a written rubric, with the applicant's own words quoted as evidence. The scores are advice, not a verdict.",
    },
    {
      id: "decision",
      label: "Your team decides",
      body: "A person on your hiring team reads the report and decides who moves forward. Any score can be changed, and the original is kept.",
    },
  ],
} as const;

export const TEAM = {
  title: "What your team sees",
  body: "One report per applicant and one list for the whole role. Every score points back to the moment in the interview it came from.",
  reportCaption: "The report: scores with the quotes behind them.",
  listCaption: "The list: every applicant for the role, in one place.",
};

export const PRIVACY = {
  title: "Privacy and fairness",
  blocks: [
    {
      title: "Fair to every applicant",
      body: "The scorer reads for meaning, so accent and grammar never cost points. The interviewer says it is an AI before the first question.",
    },
    {
      title: "Private by default",
      body: "Spoken answers become text and the audio is not kept. Transcripts and scores are visible only to your hiring team.",
    },
  ],
};

export const CLOSING = {
  title: "Try it from the applicant's side.",
  body: "Take the interview yourself. It takes about half an hour, by voice or by typing.",
  primary: "Try the interview",
};

export const NAV = {
  product: "Product",
  productLinks: [
    { href: "/#how", title: "The interview", line: "What applicants go through" },
    { href: "/#team", title: "The report", line: "What your hiring team reads" },
  ],
  links: [
    { href: "/#how", label: "How it works" },
    { href: "/#privacy", label: "Privacy" },
  ],
  signIn: "Sign in",
  cta: "Try the interview",
  menu: "Menu",
  close: "Close",
};

export const FOOTER = {
  note: "A private demo with made-up data. A person makes every hiring decision.",
  groups: [
    {
      title: "Product",
      links: [
        { href: "/#how", label: "How it works" },
        { href: "/#team", label: "What your team sees" },
      ],
    },
    {
      title: "Account",
      links: [
        { href: "/sign-in", label: "Sign in" },
        { href: "/#privacy", label: "Privacy" },
      ],
    },
  ],
};

export const INTRO_HINT = "Tap or scroll";
