/**
 * Self-improving agents (Feature 1): bounded lesson log + sanitized,
 * approval-gated prompt patch proposals. Lessons never auto-apply;
 * a human or approved gate must explicitly approve each proposal.
 */
import type { SecurityGuard } from "./security-guard.ts";

export interface Lesson {
  readonly id: string;
  readonly task: string;
  readonly outcome: "success" | "failure";
  readonly note: string;
  readonly at: string;
}

export type PatchStatus = "pending" | "approved" | "rejected";

export interface PatchProposal {
  readonly id: string;
  readonly normalizedNote: string;
  readonly count: number;
  readonly lessonIds: readonly string[];
  readonly tasks: readonly string[];
  readonly lastSeenAt: string;
  readonly status: PatchStatus;
  readonly approvedBy?: string;
}

export interface LessonLogOptions {
  maxLessons?: number;
  maxNoteLength?: number;
  maxProposals?: number;
}

function sanitizeNote(note: string, maxLen: number): string {
  const cleaned = note.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) throw new Error("lesson note must be non-empty");
  return cleaned.slice(0, maxLen);
}

function normalizeKey(note: string): string {
  return note.toLowerCase().replace(/\s+/g, " ").trim();
}

export class LessonLog {
  private lessons: Lesson[] = [];
  private readonly seenIds = new Set<string>();
  private readonly decisions = new Map<string, { status: PatchStatus; approvedBy?: string }>();
  private readonly maxLessons: number;
  private readonly maxNoteLength: number;
  private readonly maxProposals: number;

  constructor(opts: LessonLogOptions = {}) {
    if (opts.maxLessons !== undefined && (!Number.isInteger(opts.maxLessons) || opts.maxLessons < 1)) {
      throw new Error("maxLessons must be a positive integer");
    }
    if (opts.maxNoteLength !== undefined && (!Number.isInteger(opts.maxNoteLength) || opts.maxNoteLength < 10)) {
      throw new Error("maxNoteLength must be an integer >= 10");
    }
    if (opts.maxProposals !== undefined && (!Number.isInteger(opts.maxProposals) || opts.maxProposals < 1)) {
      throw new Error("maxProposals must be a positive integer");
    }
    this.maxLessons = opts.maxLessons ?? 5_000;
    this.maxNoteLength = opts.maxNoteLength ?? 500;
    this.maxProposals = opts.maxProposals ?? 50;
  }

  add(l: Lesson): void {
    if (!l || typeof l !== "object") throw new Error("lesson must be a non-null object");
    if (typeof l.id !== "string" || !l.id.trim()) throw new Error("lesson id required");
    if (typeof l.task !== "string" || !l.task.trim()) throw new Error("lesson task required");
    if (l.outcome !== "success" && l.outcome !== "failure") {
      throw new Error("lesson outcome must be 'success' or 'failure'");
    }
    if (typeof l.note !== "string") throw new Error("lesson note must be a string");
    if (typeof l.at !== "string" || !Number.isFinite(Date.parse(l.at))) {
      throw new Error("lesson at must be a valid ISO timestamp");
    }
    const id = l.id.trim();
    if (this.seenIds.has(id)) return;
    const clean: Lesson = {
      id,
      task: l.task.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(),
      outcome: l.outcome,
      note: sanitizeNote(l.note, this.maxNoteLength),
      at: new Date(Date.parse(l.at)).toISOString(),
    };
    this.seenIds.add(id);
    this.lessons.push(clean);
    while (this.lessons.length > this.maxLessons) {
      const evicted = this.lessons.shift();
      if (evicted) this.seenIds.delete(evicted.id);
    }
  }

  all(): Lesson[] {
    return this.lessons.map((l) => ({ ...l }));
  }

  failures(): Lesson[] {
    return this.lessons.filter((l) => l.outcome === "failure").map((l) => ({ ...l }));
  }

  /** Failure rate 0..1 for a given task name (or null when no lessons exist). */
  failureRate(task: string): number | null {
    const cleanTask = task.trim().toLowerCase();
    const matches = this.lessons.filter((l) => l.task.toLowerCase() === cleanTask);
    if (matches.length === 0) return null;
    const failed = matches.filter((l) => l.outcome === "failure").length;
    return failed / matches.length;
  }

  /** Build structured, unresolved patch proposals from repeated failure notes. */
  proposePatchObjects(minRepeats = 2, opts?: { sinceMs?: number }): PatchProposal[] {
    if (!Number.isInteger(minRepeats) || minRepeats < 1) {
      throw new Error("minRepeats must be a positive integer");
    }
    const sinceMs = opts?.sinceMs;
    const groups = new Map<
      string,
      { note: string; count: number; lessonIds: string[]; tasks: Set<string>; lastSeenAt: string }
    >();
    for (const f of this.lessons) {
      if (f.outcome !== "failure") continue;
      if (sinceMs !== undefined && Date.parse(f.at) < sinceMs) continue;
      const key = normalizeKey(f.note);
      if (this.decisions.has(key)) continue;
      const cur = groups.get(key);
      if (!cur) {
        groups.set(key, {
          note: f.note,
          count: 1,
          lessonIds: [f.id],
          tasks: new Set([f.task]),
          lastSeenAt: f.at,
        });
      } else {
        cur.count += 1;
        cur.lessonIds.push(f.id);
        cur.tasks.add(f.task);
        if (Date.parse(f.at) > Date.parse(cur.lastSeenAt)) cur.lastSeenAt = f.at;
      }
    }
    return [...groups.entries()]
      .filter(([, g]) => g.count >= minRepeats)
      .sort((a, b) => b[1].count - a[1].count || Date.parse(b[1].lastSeenAt) - Date.parse(a[1].lastSeenAt))
      .slice(0, this.maxProposals)
      .map(([key, g]) => ({
        id: key,
        normalizedNote: g.note,
        count: g.count,
        lessonIds: g.lessonIds,
        tasks: [...g.tasks],
        lastSeenAt: g.lastSeenAt,
        status: "pending" as const,
      }));
  }

  /** Propose quoted instruction patches from repeated failure notes. */
  proposePatches(minRepeats = 2): string[] {
    return this.proposePatchObjects(minRepeats).map(
      (p) => `Avoid repeating (${p.count}x, observed evidence): ${JSON.stringify(p.normalizedNote)}`,
    );
  }

  approvePatch(
    proposalId: string,
    approverId: string,
    opts?: { guard?: SecurityGuard; approvalToken?: string },
  ): PatchProposal | null {
    const key = normalizeKey(proposalId);
    if (!approverId.trim()) throw new Error("approverId required");
    const existing = this.proposePatchObjects(1).find((p) => p.id === key);
    if (!existing) return null;
    if (opts?.guard) {
      const req = {
        agentId: approverId.trim(),
        kind: "write" as const,
        description: `apply self-improving patch: ${existing.normalizedNote}`,
      };
      const ok = opts.approvalToken
        ? opts.guard.verifyAndConsumeApproval(opts.approvalToken, req)
        : opts.guard.check(req).allowed;
      if (!ok) throw new Error("security guard blocked patch approval");
    }
    this.decisions.set(key, { status: "approved", approvedBy: approverId.trim() });
    return { ...existing, status: "approved", approvedBy: approverId.trim() };
  }

  rejectPatch(proposalId: string): boolean {
    const key = normalizeKey(proposalId);
    if (!key) return false;
    this.decisions.set(key, { status: "rejected" });
    return true;
  }

  toJSON(): { version: 1; lessons: Lesson[]; decisions: Array<[string, { status: PatchStatus; approvedBy?: string }]> } {
    return {
      version: 1,
      lessons: this.all(),
      decisions: [...this.decisions.entries()],
    };
  }

  static fromJSON(raw: unknown, opts?: LessonLogOptions): LessonLog {
    if (!raw || typeof raw !== "object") throw new Error("invalid lesson log payload");
    const data = raw as { lessons?: unknown; decisions?: unknown };
    if (!Array.isArray(data.lessons)) throw new Error("lesson log payload missing lessons array");
    const log = new LessonLog(opts);
    for (const item of data.lessons) {
      log.add(item as Lesson);
    }
    if (Array.isArray(data.decisions)) {
      for (const entry of data.decisions) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object") {
          const dec = entry[1] as { status?: PatchStatus; approvedBy?: string };
          if (dec.status === "pending" || dec.status === "approved" || dec.status === "rejected") {
            log.decisions.set(entry[0], { status: dec.status, approvedBy: dec.approvedBy });
          }
        }
      }
    }
    return log;
  }
}
