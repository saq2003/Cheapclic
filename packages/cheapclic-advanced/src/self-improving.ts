/** Self-improving agents (Feature 1): lesson log + prompt patch proposals.
 *  Lessons never auto-apply; a human/CEO agent approves each patch. */
export interface Lesson { id: string; task: string; outcome: "success" | "failure"; note: string; at: string }
export class LessonLog {
  private lessons: Lesson[] = [];
  add(l: Lesson): void { this.lessons.push(l); }
  failures(): Lesson[] { return this.lessons.filter(l => l.outcome === "failure"); }
  /** Propose instruction patches from repeated failure notes. */
  proposePatches(minRepeats = 2): string[] {
    const counts = new Map<string, number>();
    for (const f of this.failures()) counts.set(f.note, (counts.get(f.note) ?? 0) + 1);
    return [...counts.entries()].filter(([, n]) => n >= minRepeats)
      .map(([note, n]) => `Avoid repeating (${n}x): ${note}`);
  }
}
