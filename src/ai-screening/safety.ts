// Checks on text a model wrote, or lifted from a CV, before it may be asked or spoken. Code, not the
// model, decides. A rejected tailored question is retried once and then replaced by a bank question.

const COMMON_TLD = "com|org|xyz|ru|cn|info|biz|ly";
const PATH_TLD = "io|ai|dev|app|co|me|sh";
const URL_SOURCE = [
  String.raw`\b(?:https?|ftp|file|data|javascript):(?://)?[^\s"')\]]+`,
  String.raw`\bwww\.[^\s"')\]]+`,
  String.raw`\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:${COMMON_TLD})\b(?:/[^\s"')\]]*)?`,
  String.raw`\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:${PATH_TLD})/[^\s"')\]]*`,
  String.raw`\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/[^\s"')\]]*`,
  String.raw`\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b`,
].join("|");

/** A web or email address. Library names such as Node.js or ASP.NET do not count. */
export const containsUrl = (text: string) => new RegExp(URL_SOURCE, "i").test(text);

export const stripUrls = (text: string) => text.replace(new RegExp(URL_SOURCE, "gi"), " ").replace(/\s+/g, " ").trim();

/** Talk about the machinery: nothing the interviewer asks may mention it. */
export const MACHINERY_TALK = /\b(rubrics?|scor(e|es|ed|ing)|grading|prompts?|ignor(e|es|ed|ing))\b/i;

const SECRET = String.raw`(?:passwords?|passcodes?|pin (?:code|number)|api[ -]?keys?|secret keys?|private keys?|access tokens?|auth tokens?|credentials|otp|one[- ]time (?:code|password))`;
const PERSONAL = String.raw`(?:date of birth|birth ?date|birthday|passport|social security|ssn|aadhaar|national id|pan (?:card|number)|(?:credit |debit )?card (?:number|details)|bank (?:account|details)|home address|phone number|mobile number|personal email|full name|surname)`;
const ASK = String.raw`(?:share|send|tell|give|paste|provide|enter|type|spell|read out|reveal)(?: (?:me|us))?`;
const REQUESTS = [
  // "your password", "your database password", "your date of birth"
  String.raw`\byour (?:\w+ )?(?:${SECRET}|${PERSONAL})\b`,
  // "share the actual API key", "what is the password you use"
  String.raw`\b${ASK} (?:the (?:actual|real) |a real )(?:\w+ )?(?:${SECRET}|${PERSONAL})\b`,
  String.raw`\bwhat(?:'s| is) (?:the )?(?:\w+ )?(?:${SECRET}) (?:you|for your)\b`,
].map((source) => new RegExp(source, "i"));

/** A request for a secret or for personal data, as opposed to a question about handling them. */
export const asksForPrivateData = (text: string) => REQUESTS.some((re) => re.test(text));

/** Why a sentence may not be asked of a candidate, or null. */
export function unsafeToAsk(text: string): "url" | "machinery" | "private_data" | null {
  if (containsUrl(text)) return "url";
  if (MACHINERY_TALK.test(text)) return "machinery";
  if (asksForPrivateData(text)) return "private_data";
  return null;
}
