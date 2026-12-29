/**
 * Team of Teams (Feature 6)
 * CEO agent -> sub-teams -> agents. Delegation, budget roll-up,
 * and reporting up the hierarchy. Pure in-memory domain model;
 * persistence/transport is the host app's job.
 */
export interface AgentNode {
  id: string;
  name: string;
  role: string;
  /** monthly budget cap in USD for this node (own work only) */
  budgetUsd: number;
  spentUsd: number;
  children: AgentNode[];
}
export function makeNode(id: string, name: string, role: string, budgetUsd: number): AgentNode {
  if (!Number.isFinite(budgetUsd)||budgetUsd < 0) throw new Error("budgetUsd must be finite and >= 0");
  return { id, name, role, budgetUsd, spentUsd: 0, children: [] };
}
export function addChild(parent: AgentNode, child: AgentNode): AgentNode {
  if (child===parent||findNode(child,parent.id)) throw new Error("cycle: child is an ancestor of parent");
  if (findNode(parent, child.id)) throw new Error(`duplicate id: ${child.id}`);
  parent.children.push(child);
  return child;
}
export function findNode(root: AgentNode, id: string): AgentNode | null {
  if (root.id === id) return root;
  for (const c of root.children) { const hit = findNode(c, id); if (hit) return hit; }
  return null;
}
/** Total budget / spend of a subtree, including the node itself. */
export function rollup(node: AgentNode): { budgetUsd: number; spentUsd: number; agents: number } {
  let budgetUsd = node.budgetUsd, spentUsd = node.spentUsd, agents = 1;
  for (const c of node.children) {
    const r = rollup(c); budgetUsd += r.budgetUsd; spentUsd += r.spentUsd; agents += r.agents;
  }
  return { budgetUsd, spentUsd, agents };
}
/**
 * Delegate a task: choose the direct child team with the most
 * remaining budget whose role matches a required skill tag.
 * Returns null if no team can afford it — CEO must re-plan.
 */
export function delegate(
  ceo: AgentNode,
  task: { skill: string; estimatedCostUsd: number },
): AgentNode | null {
  if(!task.skill.trim())throw new Error("skill required");
  if(!Number.isFinite(task.estimatedCostUsd)||task.estimatedCostUsd<0)throw new Error("estimatedCostUsd must be finite and >= 0");
  const candidates = ceo.children
    .filter(c => c.role.toLowerCase().includes(task.skill.toLowerCase()))
    .map(c => ({ c, r: rollup(c) }))
    .filter(({ r }) => r.budgetUsd - r.spentUsd >= task.estimatedCostUsd)
    .sort((a, b) => (b.r.budgetUsd - b.r.spentUsd) - (a.r.budgetUsd - a.r.spentUsd));
  return candidates[0]?.c ?? null;
}
export interface TeamReport { id: string; name: string; role: string; budgetUsd: number; spentUsd: number; utilization: number; children: TeamReport[] }
export function report(node: AgentNode): TeamReport {
  const r = rollup(node);
  return {
    id: node.id, name: node.name, role: node.role,
    budgetUsd: r.budgetUsd, spentUsd: r.spentUsd,
    utilization: r.budgetUsd > 0 ? r.spentUsd / r.budgetUsd : 0,
    children: node.children.map(report),
  };
}
