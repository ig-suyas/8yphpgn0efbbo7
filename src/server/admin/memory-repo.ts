// In-memory AdminRepo for unit tests. Shares interviews, turns and reports with a MemoryInterviewRepo so
// the real scoring path can be exercised. Mirrors the SQL semantics of DrizzleAdminRepo: funnel and
// trend definitions, stable sorting, the delete cascade and "delete the user when nothing references it".
import { randomUUID } from "node:crypto";
import type { FunnelCounts } from "@/lib/admin/types";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import type {
  AdminInterviewRow,
  AdminRepo,
  AdminTurnRow,
  AdminUserRow,
  AuditRow,
  AuditWrite,
  CandidateData,
  ListFilter,
  ListedInterview,
  OverrideRow,
  ReportRow,
  TrendRow,
} from "./repo";

export interface MemoryUser extends AdminUserRow {
  firstLoginAt: Date;
  lastLoginAt: Date;
}

export interface MemoryVisit {
  anonId: string;
  createdAt: Date;
  isDemo: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export class MemoryAdminRepo implements AdminRepo {
  readonly users = new Map<string, MemoryUser>();
  readonly visits: MemoryVisit[] = [];
  readonly overrides: OverrideRow[] = [];
  readonly audit: AuditRow[] = [];
  /** interviewId -> is_demo. */
  readonly demoInterviews = new Set<string>();

  constructor(readonly interviews: MemoryInterviewRepo = new MemoryInterviewRepo()) {}

  // ---------- Fixture helpers ----------

  addUser(u: Partial<MemoryUser> & { id: string; email: string }): MemoryUser {
    const now = new Date();
    const user: MemoryUser = {
      name: null,
      image: null,
      consentAt: now,
      isDemo: false,
      firstLoginAt: now,
      lastLoginAt: now,
      ...u,
    };
    this.users.set(user.id, user);
    return user;
  }

  private row(id: string): AdminInterviewRow | null {
    const i = this.interviews.interviews.get(id);
    return i ? { ...i, isDemo: this.demoInterviews.has(id) } : null;
  }

  // ---------- AdminRepo ----------

  async funnel(from: Date | null, includeDemo: boolean): Promise<FunnelCounts> {
    const inRange = (d: Date) => !from || d.getTime() >= from.getTime();
    const visitors = new Set(this.visits.filter((v) => inRange(v.createdAt) && (includeDemo || !v.isDemo)).map((v) => v.anonId)).size;
    const signedIn = [...this.users.values()].filter(
      (u) => (inRange(u.lastLoginAt) || inRange(u.firstLoginAt)) && (includeDemo || !u.isDemo),
    ).length;
    const started = [...this.interviews.interviews.values()].filter(
      (i) => inRange(i.startedAt) && (includeDemo || !this.demoInterviews.has(i.id)),
    );
    return {
      visitors,
      signedIn,
      started: started.length,
      completed: started.filter((i) => i.status === "completed").length,
      abandoned: started.filter((i) => i.status === "abandoned").length,
      inProgress: started.filter((i) => i.status === "in_progress").length,
    };
  }

  async trend(from: Date, includeDemo: boolean): Promise<TrendRow[]> {
    const rows = new Map<string, { visitors: Set<string>; started: number; completed: number }>();
    const get = (d: string) => rows.get(d) ?? rows.set(d, { visitors: new Set(), started: 0, completed: 0 }).get(d)!;
    for (const v of this.visits) if (v.createdAt >= from && (includeDemo || !v.isDemo)) get(day(v.createdAt)).visitors.add(v.anonId);
    for (const i of this.interviews.interviews.values()) {
      if (!includeDemo && this.demoInterviews.has(i.id)) continue;
      if (i.startedAt >= from) get(day(i.startedAt)).started += 1;
      if (i.status === "completed" && i.finishedAt && i.finishedAt >= from) get(day(i.finishedAt)).completed += 1;
    }
    return [...rows.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, r]) => ({ date, visitors: r.visitors.size, started: r.started, completed: r.completed }));
  }

  async firstActivity(includeDemo: boolean): Promise<Date | null> {
    const times = [
      ...this.visits.filter((v) => includeDemo || !v.isDemo).map((v) => v.createdAt.getTime()),
      ...[...this.interviews.interviews.values()].filter((i) => includeDemo || !this.demoInterviews.has(i.id)).map((i) => i.startedAt.getTime()),
    ];
    return times.length ? new Date(Math.min(...times)) : null;
  }

  async hasDemoData() {
    return this.demoInterviews.size > 0 || this.visits.some((v) => v.isDemo);
  }

  async listInterviews(f: ListFilter, offset: number, limit: number) {
    const q = f.q.toLowerCase();
    const all: ListedInterview[] = [];
    for (const i of this.interviews.interviews.values()) {
      const user = this.users.get(i.userId);
      if (!user) continue;
      const row = this.row(i.id)!;
      if (q && !(user.name ?? "").toLowerCase().includes(q) && !user.email.toLowerCase().includes(q)) continue;
      if (f.status && i.status !== f.status) continue;
      if (f.trackId && i.trackId !== f.trackId) continue;
      if (f.level && i.level !== f.level) continue;
      if (!f.includeDemo && row.isDemo) continue;
      if (f.startedFrom && i.startedAt < f.startedFrom) continue;
      const integrityCount = this.interviews.turns
        .filter((t) => t.interviewId === i.id)
        .reduce((n, t) => n + (this.interviews.signals.get(t.id)?.integrity.length ?? 0), 0);
      all.push({ interview: row, user: { ...user }, integrityCount });
    }
    const key = (r: ListedInterview): string | number =>
      f.sort === "name"
        ? (r.user.name ?? r.user.email).toLowerCase()
        : f.sort === "activity"
          ? r.interview.lastActivityAt.getTime()
          : r.interview.startedAt.getTime();
    const sign = f.dir === "asc" ? 1 : -1;
    all.sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      const c = ka < kb ? -1 : ka > kb ? 1 : a.interview.id < b.interview.id ? -1 : a.interview.id > b.interview.id ? 1 : 0;
      return c * sign;
    });
    return { rows: all.slice(offset, offset + limit), total: all.length };
  }

  async getInterview(id: string) {
    const interview = this.row(id);
    const user = interview && this.users.get(interview.userId);
    return interview && user ? { interview, user: { ...user } } : null;
  }

  async listTurnsWithSignals(interviewId: string): Promise<AdminTurnRow[]> {
    return this.interviews.turns
      .filter((t) => t.interviewId === interviewId)
      .sort((a, b) => a.seq - b.seq)
      .map((t) => {
        const s = this.interviews.signals.get(t.id);
        return { ...t, signals: s?.signals ?? null, integrity: s ? s.integrity : null, meta: structuredClone(this.interviews.meta.get(t.id) ?? null) };
      });
  }

  async listReports(ids: string[]): Promise<ReportRow[]> {
    return [...this.interviews.reports.values()]
      .filter((r) => ids.includes(r.interviewId))
      .map((r) => ({
        interviewId: r.interviewId,
        questionId: r.questionId,
        status: r.status,
        report: r.report ? structuredClone(r.report) : null,
        overallPercent: r.overallPercent,
        model: r.model,
        promptVersion: r.promptVersion,
        promptHash: r.promptHash,
        attempts: r.attempts,
      }));
  }

  async listOverrides(ids: string[]) {
    return this.overrides.filter((o) => ids.includes(o.interviewId)).map((o) => ({ ...o }));
  }

  async insertOverride(o: Omit<OverrideRow, "id" | "createdAt">, audit: AuditWrite, now: Date) {
    const row: OverrideRow = { ...o, id: randomUUID(), createdAt: now };
    this.overrides.push(row);
    await this.insertAudit(audit, now);
    return { ...row };
  }

  async deleteInterview(interviewId: string, audit: AuditWrite, now: Date) {
    const i = this.interviews.interviews.get(interviewId);
    if (!i) return null;
    // Cascade like the foreign keys: turns (and their signals), reports, overrides.
    this.interviews.interviews.delete(interviewId);
    this.demoInterviews.delete(interviewId);
    for (let k = this.interviews.turns.length - 1; k >= 0; k--) {
      const t = this.interviews.turns[k];
      if (t.interviewId === interviewId) {
        this.interviews.signals.delete(t.id);
        this.interviews.turns.splice(k, 1);
      }
    }
    for (const [key, r] of this.interviews.reports) if (r.interviewId === interviewId) this.interviews.reports.delete(key);
    for (let k = this.overrides.length - 1; k >= 0; k--) if (this.overrides[k].interviewId === interviewId) this.overrides.splice(k, 1);
    const stillUsed = [...this.interviews.interviews.values()].some((x) => x.userId === i.userId);
    const deletedUser = !stillUsed && this.users.delete(i.userId);
    await this.insertAudit(audit, now);
    return { deletedUser };
  }

  async insertAudit(audit: AuditWrite, now: Date) {
    this.audit.push({ ...structuredClone(audit), id: randomUUID(), createdAt: now });
  }

  async getCandidateData(userId: string): Promise<CandidateData | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    const mine = [...this.interviews.interviews.values()].filter((i) => i.userId === userId);
    const ids = new Set(mine.map((i) => i.id));
    const answerParts = [...this.interviews.parts].flatMap(([key, parts]) => {
      const [interviewId, answerKey] = key.split("|");
      return ids.has(interviewId) ? [...parts].map(([part, p]) => ({ interviewId, answerKey, part, text: p.text, createdAt: p.at })) : [];
    });
    return {
      user: structuredClone(user),
      interviews: (await Promise.all(mine.map((i) => this.getInterview(i.id)))).map((x) => x!.interview),
      turns: (await Promise.all(mine.map((i) => this.listTurnsWithSignals(i.id)))).flat(),
      reports: (await this.listReports([...ids])).map((r) => ({ ...r })),
      overrides: await this.listOverrides([...ids]),
      answerParts,
    };
  }

  async deleteCandidateData(userId: string, audit: (counts: { interviews: number }) => AuditWrite, now: Date) {
    if (!this.users.has(userId)) return null;
    const ids = [...this.interviews.interviews.values()].filter((i) => i.userId === userId).map((i) => i.id);
    for (const id of ids) {
      this.interviews.interviews.delete(id);
      this.demoInterviews.delete(id);
      for (let k = this.interviews.turns.length - 1; k >= 0; k--) {
        const t = this.interviews.turns[k];
        if (t.interviewId !== id) continue;
        this.interviews.signals.delete(t.id);
        this.interviews.meta.delete(t.id);
        this.interviews.turns.splice(k, 1);
      }
      for (const [key, r] of this.interviews.reports) if (r.interviewId === id) this.interviews.reports.delete(key);
      for (let k = this.overrides.length - 1; k >= 0; k--) if (this.overrides[k].interviewId === id) this.overrides.splice(k, 1);
      for (const key of this.interviews.parts.keys()) if (key.startsWith(`${id}|`)) this.interviews.parts.delete(key);
    }
    this.users.delete(userId);
    const counts = { interviews: ids.length };
    await this.insertAudit(audit(counts), now);
    return counts;
  }
}
