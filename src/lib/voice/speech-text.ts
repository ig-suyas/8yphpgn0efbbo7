// What the voice actually reads: a sentence cleaned for speech. Numbers and symbols spelled out,
// abbreviations expanded, technical terms respelled so the voice says them the way engineers do, and
// no markdown or code. Pure, NO IMPORTS (`npm run voice:build` uses it for every clip, the Kokoro
// worker for every runtime sentence). Clips stay keyed by the on-screen sentence; only the audio
// changes, so captions always show the original words.

/** Bump when the rules change: the clip build regenerates everything. */
export const SPEECH_TEXT_VERSION = 1;

/** Technical terms -> how they are said. Whole words, case-insensitive unless noted. */
export const PRONUNCIATIONS: [RegExp, string][] = [
  [/\bPostgreSQL\b/gi, "Postgres Q L"],
  [/\bPostgres\b/gi, "Postgres"],
  [/\bMySQL\b/gi, "My S Q L"],
  [/\bNoSQL\b/gi, "No S Q L"],
  [/\bSQLite\b/gi, "S Q Lite"],
  [/\bSQL\b/g, "S Q L"],
  [/\bKubernetes\b/gi, "Koo-ber-net-eez"],
  [/\bk8s\b/gi, "Koo-ber-net-eez"],
  [/\bnginx\b/gi, "engine X"],
  [/\bgRPC\b/g, "G R P C"],
  [/\bOAuth\s?2(\.0)?\b/gi, "oh auth two"],
  [/\bOAuth\b/gi, "oh auth"],
  [/\bJWTs\b/g, "J W Ts"],
  [/\bJWT\b/g, "J W T"],
  [/\bAPIs\b/g, "A P Is"],
  [/\bAPI\b/g, "A P I"],
  [/\bURLs\b/g, "U R Ls"],
  [/\bURL\b/g, "U R L"],
  [/\bUI\b/g, "U I"],
  [/\bUX\b/g, "U X"],
  [/\bCI\/CD\b/g, "C I C D"],
  [/\bCSS\b/g, "C S S"],
  [/\bHTML\b/g, "H T M L"],
  [/\bHTTPS\b/g, "H T T P S"],
  [/\bHTTP\b/g, "H T T P"],
  [/\bJSON\b/g, "jay-son"],
  [/\bYAML\b/g, "yamel"],
  [/\bAWS\b/g, "A W S"],
  [/\bGCP\b/g, "G C P"],
  [/\bS3\b/g, "S three"],
  [/\bEC2\b/g, "E C two"],
  [/\bCPU\b/g, "C P U"],
  [/\bGPU\b/g, "G P U"],
  [/\bRAM\b/g, "ram"],
  [/\bDNS\b/g, "D N S"],
  [/\bTCP\b/g, "T C P"],
  [/\bUDP\b/g, "U D P"],
  [/\bTLS\b/g, "T L S"],
  [/\bSSL\b/g, "S S L"],
  [/\bSSO\b/g, "S S O"],
  [/\bORM\b/g, "O R M"],
  [/\bSDK\b/g, "S D K"],
  [/\bCLI\b/g, "C L I"],
  [/\bIDE\b/g, "I D E"],
  [/\bLLMs?\b/g, "L L M"],
  [/\bQA\b/g, "Q A"],
  [/\bSLAs?\b/g, "S L A"],
  [/\bSLOs?\b/g, "S L O"],
  [/\bp(50|90|95|99)\b/gi, "P $1"],
  [/\bGitHub\b/gi, "Git Hub"],
  [/\bGitLab\b/gi, "Git Lab"],
  [/\bTypeScript\b/gi, "Type Script"],
  [/\bJavaScript\b/gi, "Java Script"],
  [/\bNode\.js\b/gi, "Node J S"],
  [/\bNext\.js\b/gi, "Next J S"],
  [/\bVue\.js\b/gi, "View J S"],
  [/\b([A-Za-z]+)\.js\b/g, "$1 J S"],
  [/\bReact\b/g, "React"],
  [/\basync\b/gi, "a-sink"],
  [/\bawait\b/gi, "a-wait"],
  [/\bRedis\b/gi, "Reddis"],
  [/\bDjango\b/gi, "Jango"],
  [/\bKafka\b/gi, "Kafka"],
  [/\bcron\b/gi, "cron"],
  [/\bidempotent\b/gi, "eye-dem-potent"],
  [/\bidempotency\b/gi, "eye-dem-potency"],
  [/\bcache\b/gi, "cash"],
  [/\bcaches\b/gi, "cashes"],
  [/\bcaching\b/gi, "cashing"],
  [/\bcached\b/gi, "cashed"],
];

/** A number as written: 1,234 or 1234, optionally with decimals (a trailing comma is punctuation). */
const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;

const ABBREVIATIONS: [RegExp, string][] = [
  [/\be\.g\.,?/gi, "for example,"],
  [/\bi\.e\.,?/gi, "that is,"],
  [/\betc\./gi, "and so on."],
  [/\bvs\.?(?=\s)/gi, "versus"],
  [/\bapprox\.?(?=\s)/gi, "about"],
  [/\bw\/o\b/gi, "without"],
  [/\bw\/(?=\s)/gi, "with"],
];

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** An integer in words (0 .. 999,999,999). */
export function numberToWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999_999) return String(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberToWords(n % 100)}` : ""}`;
  if (n < 1_000_000) return `${numberToWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${numberToWords(n % 1000)}` : ""}`;
  return `${numberToWords(Math.floor(n / 1_000_000))} million${n % 1_000_000 ? ` ${numberToWords(n % 1_000_000)}` : ""}`;
}

const UNITS: Record<string, [string, string]> = {
  ms: ["millisecond", "milliseconds"],
  s: ["second", "seconds"],
  sec: ["second", "seconds"],
  min: ["minute", "minutes"],
  h: ["hour", "hours"],
  kb: ["kilobyte", "kilobytes"],
  mb: ["megabyte", "megabytes"],
  gb: ["gigabyte", "gigabytes"],
  tb: ["terabyte", "terabytes"],
  k: ["thousand", "thousand"],
  m: ["million", "million"],
  x: ["times", "times"],
};

function spellNumber(raw: string): string {
  const clean = raw.replace(/,/g, "");
  if (/^\d+\.\d+$/.test(clean)) {
    const [int, frac] = clean.split(".");
    return `${numberToWords(Number(int))} point ${[...frac].map((d) => ONES[Number(d)]).join(" ")}`;
  }
  const n = Number(clean);
  // Years read as years ("twenty twenty-four").
  if (Number.isInteger(n) && n >= 1900 && n <= 2099 && !raw.includes(",")) {
    const hi = Math.floor(n / 100);
    const lo = n % 100;
    return `${numberToWords(hi)} ${lo === 0 ? "hundred" : lo < 10 ? `oh ${ONES[lo]}` : numberToWords(lo)}`;
  }
  return numberToWords(n);
}

/** Clean one sentence for speech. The result is what the voice says; the screen keeps the original. */
export function speechText(sentence: string): string {
  let s = sentence.normalize("NFKC");
  // Markdown and code never reach the voice.
  s = s.replace(/```[\s\S]*?```/g, " ").replace(/`([^`]*)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,!?])/g, "$1$2");
  s = s.replace(/https?:\/\/\S+/g, "the link").replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "");
  for (const [re, out] of ABBREVIATIONS) s = s.replace(re, out);
  for (const [re, out] of PRONUNCIATIONS) s = s.replace(re, out);
  // Numbers with units, percentages, money, ranges.
  s = s.replace(/\$(\d[\d,]*(?:\.\d+)?)/g, (_, n: string) => `${spellNumber(n)} dollars`);
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (_, n: string) => `${spellNumber(n)} percent`);
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?(ms|sec|min|kb|mb|gb|tb|s|h|k|m|x)\b/gi, (_, n: string, u: string) => {
    const unit = UNITS[u.toLowerCase()];
    const words = spellNumber(n);
    return `${words} ${Number(n.replace(/,/g, "")) === 1 ? unit[0] : unit[1]}`;
  });
  s = s.replace(/(\d+)\s?[-–]\s?(\d+)/g, (_, a: string, b: string) => `${spellNumber(a)} to ${spellNumber(b)}`);
  s = s.replace(new RegExp(NUM, "g"), (n) => spellNumber(n));
  // Symbols.
  s = s
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s*\+\s*/g, " plus ")
    .replace(/\s*=\s*/g, " equals ")
    .replace(/\s*@\s*/g, " at ")
    .replace(/(\w)\/(\w)/g, "$1 or $2")
    .replace(/[#*_~^<>{}[\]|\\]/g, " ")
    .replace(/[–—]/g, ", ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}
