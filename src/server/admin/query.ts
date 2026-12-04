// Admin request parsing: zod schemas, pagination caps, size limits. Server-side only.
import { z } from "zod";
import type { ListQuery, RangeKey } from "@/lib/admin/types";

/** Hard cap for any admin page size. */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;
/** Hard cap on CSV rows per export. */
export const MAX_EXPORT_ROWS = 5_000;
export const RECENT_LIMIT = 6;
export const MAX_ADMIN_BODY_BYTES = 8 * 1024;

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

const pageNumber = z.preprocess(first, z.coerce.number().int().min(1).max(10_000)).catch(1);
const pageSize = z
  .preprocess(first, z.coerce.number().int())
  .transform((n) => Math.min(MAX_PAGE_SIZE, Math.max(1, n)))
  .catch(DEFAULT_PAGE_SIZE);

const sample = z.preprocess(first, z.enum(["show", "hide"])).catch("show");

export const RangeSchema = z.preprocess(first, z.enum(["7d", "30d", "all"])).catch("30d");

export const ListQuerySchema = z.object({
  q: z
    .preprocess(first, z.string())
    .transform((s) => s.trim().slice(0, 100))
    .catch(""),
  status: z.preprocess(first, z.enum(["in_progress", "completed", "abandoned"]).nullable()).catch(null),
  track: z.preprocess(first, z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).nullable()).catch(null),
  level: z.preprocess(first, z.enum(["intern", "junior", "mid", "senior"]).nullable()).catch(null),
  sort: z.preprocess(first, z.enum(["started", "activity", "name"])).catch("started"),
  dir: z.preprocess(first, z.enum(["asc", "desc"])).catch("desc"),
  page: pageNumber,
  pageSize,
  sample,
});

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function toRecord(p: Params): Record<string, unknown> {
  if (p instanceof URLSearchParams) {
    const out: Record<string, string> = {};
    for (const [k, v] of p) if (!(k in out)) out[k] = v;
    return out;
  }
  return p;
}

/** Lenient: anything invalid falls back to a default, and the page size is always capped. */
export function parseListQuery(params: Params): ListQuery {
  const raw = toRecord(params);
  const r = ListQuerySchema.parse({ status: null, track: null, level: null, ...raw });
  return {
    q: r.q,
    status: r.status ?? null,
    track: r.track ?? null,
    level: r.level ?? null,
    sort: r.sort,
    dir: r.dir,
    page: r.page,
    pageSize: r.pageSize,
    includeSample: r.sample !== "hide",
  };
}

export function parseOverviewQuery(params: Params): { range: RangeKey; includeSample: boolean } {
  const raw = toRecord(params);
  return { range: RangeSchema.parse(raw.range), includeSample: sample.parse(raw.sample) !== "hide" };
}

/** Back to URL search params (only non-default values). */
export function listQueryToParams(q: ListQuery, overrides: Partial<ListQuery> = {}): URLSearchParams {
  const v = { ...q, ...overrides };
  const p = new URLSearchParams();
  if (v.q) p.set("q", v.q);
  if (v.status) p.set("status", v.status);
  if (v.track) p.set("track", v.track);
  if (v.level) p.set("level", v.level);
  if (v.sort !== "started") p.set("sort", v.sort);
  if (v.dir !== "desc") p.set("dir", v.dir);
  if (v.page !== 1) p.set("page", String(v.page));
  if (v.pageSize !== DEFAULT_PAGE_SIZE) p.set("pageSize", String(v.pageSize));
  if (!v.includeSample) p.set("sample", "hide");
  return p;
}

// ---------- Request bodies (strict) ----------

export const OverrideBodySchema = z.strictObject({
  questionId: z.string().min(1).max(120),
  criterion: z.string().min(1).max(200),
  newScore: z.number().int().min(0).max(4),
  reason: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(3, "Add a short reason").max(1000)),
});
export type OverrideBody = z.infer<typeof OverrideBodySchema>;

export const RetryBodySchema = z.strictObject({
  questionId: z.string().min(1).max(120),
});

export const DeleteBodySchema = z.strictObject({
  confirmEmail: z.string().min(3).max(320),
});

export const InterviewIdParam = z.uuid();
export const UserIdParam = z.uuid();
