/** Security guard agent (Feature 10): policy check before any agent action.
 *  Deny-by-default for money, deletion, and external sends. */
export type ActionKind = "read" | "write" | "spend" | "delete" | "send_external" | "computer";
export interface GuardRequest { agentId: string; kind: ActionKind; description: string; amountUsd?: number }
export interface GuardDecision { allowed: boolean; needsApproval: boolean; reason: string }
export class SecurityGuard {
  private spendLimitUsd: number;
  constructor(spendLimitUsd = 0) { if(!Number.isFinite(spendLimitUsd)||spendLimitUsd<0)throw new Error('spendLimitUsd must be finite and >= 0'); this.spendLimitUsd = spendLimitUsd; }
  check(req: GuardRequest): GuardDecision {
    if (req.kind === "read") return { allowed: true, needsApproval: false, reason: "read-only" };
    if (req.kind === "spend" && (!Number.isFinite(req.amountUsd) || (req.amountUsd ?? -1) < 0))
      return { allowed: false, needsApproval: true, reason: "spend amount missing or invalid" };
    if (req.kind === "spend" && (req.amountUsd ?? 0) > this.spendLimitUsd)
      return { allowed: false, needsApproval: true, reason: `spend $${req.amountUsd} exceeds limit $${this.spendLimitUsd}` };
    if (req.kind === "delete" || req.kind === "send_external" || req.kind === "computer")
      return { allowed: false, needsApproval: true, reason: `${req.kind} always needs human approval` };
    return { allowed: true, needsApproval: false, reason: "within policy" };
  }
}
