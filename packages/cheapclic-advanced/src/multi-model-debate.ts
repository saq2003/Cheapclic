/** Multi-model debate (Feature 2): collect answers, majority/score vote.
 *  Model calls are injected; this module only judges. */
export interface Candidate { modelId: string; answer: string; confidence: number }
export function judge(candidates: Candidate[]): Candidate | null {
  if (candidates.length === 0) return null;
  const byAnswer = new Map<string, { total: number; best: Candidate }>();
  for (const c of candidates) {
    if(!Number.isFinite(c.confidence)||c.confidence<0||c.confidence>1)throw new Error("confidence must be 0..1");
    const key = c.answer.trim().toLowerCase();
    const cur = byAnswer.get(key);
    if (!cur) byAnswer.set(key, { total: c.confidence, best: c });
    else { cur.total += c.confidence; if (c.confidence > cur.best.confidence) cur.best = c; }
  }
  return [...byAnswer.values()].sort((a, b) => b.total - a.total)[0].best;
}
export type ModelCaller = (modelId: string, prompt: string) => Promise<Candidate>;
export async function debate(models: string[], prompt: string, call: ModelCaller): Promise<Candidate | null> {
  const settled=await Promise.allSettled(models.map(m=>call(m,prompt)));
  const ok=settled.filter((s):s is PromiseFulfilledResult<Candidate>=>s.status==="fulfilled").map(s=>s.value);
  if(ok.length===0&&models.length>0)throw new Error("all models failed");
  return judge(ok);
}
