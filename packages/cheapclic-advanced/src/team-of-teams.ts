/**
 * Team of Teams (Feature 6)
 * CEO agent -> sub-teams -> agents. Cycle-safe iterative traversal,
 * global ID uniqueness, budget roll-up, spend recording, skill+budget
 * delegation, and O(N) hierarchical reporting.
 */
export interface AgentNode {
  id: string;
  name: string;
  role: string;
  /** monthly budget cap in USD for this node (own work only) */
  budgetUsd: number;
  spentUsd: number;
  children: AgentNode[];
  /** optional explicit skill tags for exact delegation matching */
  skills?: string[];
}

function toCents(usd: number): number {
  return Math.round(usd * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

function assertNonEmpty(value: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function assertMoney(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be finite and >= 0`);
  }
  return fromCents(toCents(value));
}

function validateNodeMoney(node: AgentNode): { budgetCents: number; spentCents: number } {
  if (typeof node.budgetUsd !== "number" || !Number.isFinite(node.budgetUsd) || node.budgetUsd < 0) {
    throw new Error(`invalid budgetUsd on node ${node.id}`);
  }
  if (typeof node.spentUsd !== "number" || !Number.isFinite(node.spentUsd) || node.spentUsd < 0) {
    throw new Error(`invalid spentUsd on node ${node.id}`);
  }
  return { budgetCents: toCents(node.budgetUsd), spentCents: toCents(node.spentUsd) };
}

function collectNodes(root: AgentNode): Set<AgentNode> {
  const visited = new Set<AgentNode>();
  const stack: AgentNode[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const child of current.children) {
      if (!visited.has(child)) stack.push(child);
    }
  }
  return visited;
}

export function makeNode(
  id: string,
  name: string,
  role: string,
  budgetUsd: number,
  skills?: readonly string[],
): AgentNode {
  return {
    id: assertNonEmpty(id, "id"),
    name: assertNonEmpty(name, "name"),
    role: assertNonEmpty(role, "role"),
    budgetUsd: assertMoney(budgetUsd, "budgetUsd"),
    spentUsd: 0,
    children: [],
    ...(skills ? { skills: skills.map((s) => s.trim().toLowerCase()).filter(Boolean) } : {}),
  };
}

const parentLinks = new WeakMap<AgentNode, AgentNode>();

function findTreeRoot(node: AgentNode): AgentNode {
  const seen = new Set<AgentNode>();
  let cur = node;
  while (true) {
    if (seen.has(cur)) return cur;
    seen.add(cur);
    const parent = parentLinks.get(cur);
    if (!parent) return cur;
    cur = parent;
  }
}

export function addChild(parent: AgentNode, child: AgentNode): AgentNode {
  const childNodes = collectNodes(child);
  if (childNodes.has(parent)) {
    throw new Error("cycle: child is an ancestor of parent");
  }
  const existingParent = parentLinks.get(child);
  if (existingParent) {
    throw new Error(`cycle/diamond: node ${child.id} already has parent ${existingParent.id}`);
  }
  const root = findTreeRoot(parent);
  const treeNodes = collectNodes(root);
  for (const existing of treeNodes) {
    if (childNodes.has(existing)) {
      throw new Error(`cycle/diamond: node ${existing.id} is already in tree`);
    }
  }
  const treeIds = new Set([...treeNodes].map((n) => n.id));
  for (const incoming of childNodes) {
    if (treeIds.has(incoming.id)) {
      throw new Error(`duplicate id: ${incoming.id}`);
    }
  }
  parent.children.push(child);
  parentLinks.set(child, parent);
  return child;
}

export function removeChild(parent: AgentNode, childId: string): AgentNode | null {
  const idx = parent.children.findIndex((c) => c.id === childId);
  if (idx === -1) return null;
  const [removed] = parent.children.splice(idx, 1);
  if (removed && parentLinks.get(removed) === parent) {
    parentLinks.delete(removed);
  }
  return removed ?? null;
}

export function findNode(root: AgentNode, id: string): AgentNode | null {
  const visited = new Set<AgentNode>();
  const stack: AgentNode[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    if (current.id === id) return current;
    for (let i = current.children.length - 1; i >= 0; i -= 1) {
      stack.push(current.children[i]!);
    }
  }
  return null;
}

export function recordSpend(node: AgentNode, amountUsd: number): number {
  const amount = assertMoney(amountUsd, "amountUsd");
  const cur = validateNodeMoney(node);
  node.spentUsd = fromCents(cur.spentCents + toCents(amount));
  return node.spentUsd;
}

export function setBudget(node: AgentNode, budgetUsd: number): number {
  node.budgetUsd = assertMoney(budgetUsd, "budgetUsd");
  return node.budgetUsd;
}

/** Total budget / spend of a subtree, including the node itself (cycle-safe, iterative). */
export function rollup(node: AgentNode): { budgetUsd: number; spentUsd: number; agents: number } {
  const visited = new Set<AgentNode>();
  const stack: AgentNode[] = [node];
  let budgetCents = 0;
  let spentCents = 0;
  let agents = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const m = validateNodeMoney(current);
    budgetCents += m.budgetCents;
    spentCents += m.spentCents;
    agents += 1;
    for (const child of current.children) {
      if (!visited.has(child)) stack.push(child);
    }
  }
  return { budgetUsd: fromCents(budgetCents), spentUsd: fromCents(spentCents), agents };
}

function matchesSkill(node: AgentNode, skill: string): boolean {
  const needle = skill.trim().toLowerCase();
  if (!needle) return false;
  if (node.skills && node.skills.includes(needle)) return true;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordBoundary = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return wordBoundary.test(node.role);
}

/**
 * Delegate a task: choose the child team (direct by default, or recursive)
 * with the most remaining budget whose role/skills match the required skill tag.
 * Optionally reserves the estimated cost so concurrent delegations cannot overcommit.
 */
export function delegate(
  ceo: AgentNode,
  task: { skill: string; estimatedCostUsd: number },
  opts: { recursive?: boolean; reserve?: boolean } = {},
): AgentNode | null {
  if (typeof task.skill !== "string" || !task.skill.trim()) throw new Error("skill required");
  if (!Number.isFinite(task.estimatedCostUsd) || task.estimatedCostUsd < 0) {
    throw new Error("estimatedCostUsd must be finite and >= 0");
  }
  const requiredCents = toCents(task.estimatedCostUsd);
  const pool: AgentNode[] = [];
  if (opts.recursive) {
    const visited = new Set<AgentNode>([ceo]);
    const stack: AgentNode[] = [...ceo.children];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      pool.push(cur);
      for (const ch of cur.children) {
        if (!visited.has(ch)) stack.push(ch);
      }
    }
  } else {
    pool.push(...ceo.children);
  }

  const candidates = pool
    .filter((c) => matchesSkill(c, task.skill))
    .map((c) => {
      const r = rollup(c);
      const remainingCents = toCents(r.budgetUsd) - toCents(r.spentUsd);
      return { c, remainingCents };
    })
    .filter(({ remainingCents }) => remainingCents >= requiredCents)
    .sort((a, b) => b.remainingCents - a.remainingCents);

  const chosen = candidates[0]?.c ?? null;
  if (chosen && opts.reserve) {
    recordSpend(chosen, task.estimatedCostUsd);
  }
  return chosen;
}

export interface TeamReport {
  id: string;
  name: string;
  role: string;
  budgetUsd: number;
  spentUsd: number;
  agents: number;
  utilization: number;
  overspent: boolean;
  children: TeamReport[];
}

/** O(N) single-pass post-order report (cycle-safe, iterative). */
export function report(root: AgentNode): TeamReport {
  const reports = new Map<AgentNode, TeamReport>();
  const totals = new Map<AgentNode, { budgetCents: number; spentCents: number; agents: number }>();
  const order: AgentNode[] = [];
  const visited = new Set<AgentNode>();
  const stack: AgentNode[] = [root];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    order.push(current);
    for (const child of current.children) {
      if (!visited.has(child)) stack.push(child);
    }
  }

  for (let i = order.length - 1; i >= 0; i -= 1) {
    const node = order[i]!;
    const own = validateNodeMoney(node);
    let budgetCents = own.budgetCents;
    let spentCents = own.spentCents;
    let agents = 1;
    const childReports: TeamReport[] = [];
    for (const child of node.children) {
      const ct = totals.get(child);
      const cr = reports.get(child);
      if (ct && cr) {
        budgetCents += ct.budgetCents;
        spentCents += ct.spentCents;
        agents += ct.agents;
        childReports.push(cr);
      }
    }
    totals.set(node, { budgetCents, spentCents, agents });
    const overspent = spentCents > budgetCents;
    const utilization = budgetCents > 0 ? spentCents / budgetCents : spentCents > 0 ? Infinity : 0;
    reports.set(node, {
      id: node.id,
      name: node.name,
      role: node.role,
      budgetUsd: fromCents(budgetCents),
      spentUsd: fromCents(spentCents),
      agents,
      utilization,
      overspent,
      children: childReports,
    });
  }

  return reports.get(root)!;
}

/** Registry-backed org hierarchy guaranteeing global ID uniqueness and O(1) lookup. */
export class TeamHierarchy {
  readonly root: AgentNode;
  private readonly byId = new Map<string, AgentNode>();
  private readonly parentOf = new WeakMap<AgentNode, AgentNode>();

  constructor(root: AgentNode) {
    this.root = root;
    this.indexSubtree(root);
  }

  private indexSubtree(node: AgentNode, parent?: AgentNode): void {
    if (this.byId.has(node.id)) throw new Error(`duplicate id: ${node.id}`);
    this.byId.set(node.id, node);
    if (parent) this.parentOf.set(node, parent);
    for (const child of node.children) {
      this.indexSubtree(child, node);
    }
  }

  findById(id: string): AgentNode | null {
    return this.byId.get(id) ?? null;
  }

  getParent(node: AgentNode): AgentNode | null {
    return this.parentOf.get(node) ?? null;
  }

  attach(parentId: string, child: AgentNode): AgentNode {
    const parent = this.byId.get(parentId);
    if (!parent) throw new Error(`unknown parent ${parentId}`);
    if (this.parentOf.has(child) || child === this.root) {
      throw new Error(`node ${child.id} is already attached in this hierarchy`);
    }
    addChild(parent, child);
    this.indexSubtree(child, parent);
    return child;
  }

  detach(childId: string): AgentNode | null {
    const node = this.byId.get(childId);
    if (!node || node === this.root) return null;
    const parent = this.parentOf.get(node);
    if (!parent) return null;
    removeChild(parent, childId);
    this.parentOf.delete(node);
    for (const n of collectNodes(node)) {
      this.byId.delete(n.id);
    }
    return node;
  }
}
