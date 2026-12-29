/** Memory system (Feature 4): keyed facts with recall by keyword.
 *  In-memory reference impl; host swaps in DB/vector store behind same API. */
export interface MemoryFact { key: string; value: string; tags: string[]; updatedAt: string }
export class AgentMemory {
  private facts = new Map<string, MemoryFact>();
  remember(key: string, value: string, tags: string[] = []): void {
    this.facts.set(key, { key, value, tags, updatedAt: new Date().toISOString() });
  }
  recall(query: string): MemoryFact[] {
    const q = query.trim().toLowerCase(); if(!q) return [];
    return [...this.facts.values()].filter(f =>
      f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q) ||
      f.tags.some(t => t.toLowerCase().includes(q)));
  }
  forget(key: string): boolean { return this.facts.delete(key); }
  get size(): number { return this.facts.size; }
}
