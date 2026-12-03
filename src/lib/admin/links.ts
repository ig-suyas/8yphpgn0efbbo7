// URL builders for the admin dashboard (server and client).
import type { ListQuery } from "./types";

/** Build a list URL. `base` may carry fixed params (the dev preview uses ?view=candidates). */
export function listHref(base: string, q: Partial<ListQuery> & { page?: number }): string {
  const [path, query = ""] = base.split("?");
  const p = new URLSearchParams(query);
  if (q.q) p.set("q", q.q);
  if (q.status) p.set("status", q.status);
  if (q.track) p.set("track", q.track);
  if (q.level) p.set("level", q.level);
  if (q.sort && q.sort !== "started") p.set("sort", q.sort);
  if (q.dir && q.dir !== "desc") p.set("dir", q.dir);
  if (q.page && q.page > 1) p.set("page", String(q.page));
  if (q.pageSize && q.pageSize !== 25) p.set("pageSize", String(q.pageSize));
  if (q.includeSample === false) p.set("sample", "hide");
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

/** Set or delete query params on a base URL that may already carry some. */
export function hrefWith(base: string, params: Record<string, string | null>): string {
  const [path, query = ""] = base.split("?");
  const p = new URLSearchParams(query);
  for (const [k, v] of Object.entries(params)) {
    if (v === null) p.delete(k);
    else p.set(k, v);
  }
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}
