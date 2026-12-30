import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { useCompany } from "../context/CompanyContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";

/**
 * Cheapclic Advanced workspace preview.
 * Scoped per active company (`useCompany`) and persisted in company-namespaced
 * browser storage while running in demo mode without external API keys.
 * Live adapters and hardened domain modules live in `packages/cheapclic-advanced`.
 */

type ModelOption = {
  id: string;
  inputPerMillion: number;
  outputPerMillion: number;
  quality: number;
};

const MODELS: ModelOption[] = [
  { id: "gemini-2.0-flash", inputPerMillion: 0.1, outputPerMillion: 0.4, quality: 0.84 },
  { id: "gpt-4o-mini", inputPerMillion: 0.15, outputPerMillion: 0.6, quality: 0.82 },
  { id: "deepseek-chat", inputPerMillion: 0.27, outputPerMillion: 1.1, quality: 0.85 },
  { id: "gpt-4o", inputPerMillion: 2.5, outputPerMillion: 10, quality: 0.93 },
];

export function parseStrictNumber(raw: string): number {
  if (typeof raw !== "string" || raw.trim() === "") return Number.NaN;
  return Number(raw);
}

export function pickCheapestModel(
  qualityFloor: number,
  inputTokens: number,
  outputTokens = 20_000,
) {
  if (!Number.isFinite(qualityFloor) || qualityFloor < 0 || qualityFloor > 1) return null;
  if (!Number.isFinite(inputTokens) || inputTokens < 0) return null;
  if (!Number.isFinite(outputTokens) || outputTokens < 0) return null;
  const pool = MODELS.filter((m) => m.quality >= qualityFloor)
    .map((m) => ({
      ...m,
      cost: (inputTokens / 1e6) * m.inputPerMillion + (outputTokens / 1e6) * m.outputPerMillion,
    }))
    .sort((a, b) => a.cost - b.cost || b.quality - a.quality);
  return pool.length ? pool : null;
}

type TeamNode = { name: string; budget: number; children?: TeamNode[] };

const TEAM: TeamNode = {
  name: "CEO Agent",
  budget: 500,
  children: [
    {
      name: "Business Team",
      budget: 200,
      children: [
        { name: "Store Agent", budget: 80 },
        { name: "Ads Agent", budget: 70 },
      ],
    },
    { name: "Research Team", budget: 150, children: [{ name: "Income Scout", budget: 60 }] },
    { name: "Dev Team", budget: 150, children: [{ name: "Coder Agent", budget: 100 }] },
  ],
};

function TeamTree({ node, depth = 0 }: { node: TeamNode; depth?: number }) {
  return (
    <div className={depth > 0 ? "border-l border-border pl-4" : undefined}>
      <div className="flex items-baseline justify-between gap-2 py-1 text-sm">
        <span className="font-medium">{node.name}</span>
        <span className="font-mono tabular-nums text-xs text-muted-foreground">
          ${node.budget.toFixed(2)}
        </span>
      </div>
      {(node.children ?? []).map((child) => (
        <TeamTree key={child.name} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

const IDEAS = [
  { title: "Lab report templates service", demand: 0.8, competition: 0.3, margin: 0.85, speed: 0.7 },
  { title: "Hindi AI shorts channel", demand: 0.9, competition: 0.8, margin: 0.5, speed: 0.6 },
  { title: "Local shop WhatsApp catalog", demand: 0.75, competition: 0.4, margin: 0.7, speed: 0.9 },
];

export function rankIdeas() {
  return IDEAS.map((i) => ({
    ...i,
    score: i.demand * 0.35 + i.margin * 0.3 + i.speed * 0.2 + (1 - i.competition) * 0.15,
  })).sort((a, b) => b.score - a.score);
}

export const STAGES = [
  "idea",
  "store_built",
  "products_listed",
  "selling",
  "reporting",
] as const;

export function buildUpiLink(upiId: string, amount: number): string | null {
  const id = upiId.trim();
  if (!/^[\w.-]{2,}@[a-zA-Z][a-zA-Z0-9.-]*$/.test(id)) return null;
  if (!Number.isFinite(amount) || Math.round(amount * 100) <= 0) return null;
  return `upi://pay?pa=${encodeURIComponent(id)}&pn=Cheapclic&am=${amount.toFixed(2)}&cu=INR`;
}

export function validateStoredStage(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return 0;
  return Math.min(Math.max(raw, 0), STAGES.length - 1);
}

export function validateStoredMemory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readStorageJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStorageJson(key: string, value: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function storageKeys(companyId: string) {
  return {
    stage: `cheapclic:${companyId}:stage`,
    memory: `cheapclic:${companyId}:memory`,
  };
}

export function evaluateGuardPreview(kind: string, amountUsd: number, limitUsd: number) {
  const allowedKinds = new Set([
    "read",
    "write",
    "spend",
    "delete",
    "send_external",
    "computer",
    "voice",
    "video",
  ]);
  if (!allowedKinds.has(kind)) {
    return { allowed: false, reason: `Unknown action kind "${kind}" denied by default.` };
  }
  if (kind === "read") return { allowed: true, reason: "Read-only action allowed within policy." };
  if (kind === "spend") {
    if (!Number.isFinite(amountUsd) || amountUsd < 0 || !Number.isFinite(limitUsd) || limitUsd < 0) {
      return { allowed: false, reason: "Invalid spend amount or limit — requires approval." };
    }
    return amountUsd <= limitUsd
      ? { allowed: true, reason: `Spend $${amountUsd.toFixed(2)} is within $${limitUsd.toFixed(2)} cap.` }
      : { allowed: false, reason: `Spend $${amountUsd.toFixed(2)} exceeds $${limitUsd.toFixed(2)} cap — approval required.` };
  }
  return { allowed: false, reason: `${kind} always requires explicit human approval.` };
}

export function CheapclicAdvanced() {
  const { setBreadcrumbs } = useBreadcrumbs();
  const { selectedCompanyId } = useCompany();
  useEffect(() => {
    setBreadcrumbs([{ label: "Cheapclic Advanced" }]);
  }, [setBreadcrumbs]);

  const scopeId = selectedCompanyId ?? "";
  const [storageError, setStorageError] = useState<string | null>(null);

  const [quality, setQuality] = useState("0.85");
  const [inputTokens, setInputTokens] = useState("100000");
  const [outputTokens, setOutputTokens] = useState("20000");
  const costPool = useMemo(
    () =>
      pickCheapestModel(
        parseStrictNumber(quality),
        parseStrictNumber(inputTokens),
        parseStrictNumber(outputTokens),
      ),
    [quality, inputTokens, outputTokens],
  );

  const [stage, setStage] = useState<number>(0);
  const [memory, setMemory] = useState<string[]>([]);
  const [memoryInput, setMemoryInput] = useState("");
  const [memorySearch, setMemorySearch] = useState("");

  useEffect(() => {
    if (!scopeId) {
      setStage(0);
      setMemory([]);
      setStorageError(null);
      return;
    }
    const keys = storageKeys(scopeId);
    setStage(validateStoredStage(readStorageJson(keys.stage)));
    setMemory(validateStoredMemory(readStorageJson(keys.memory)));
    setStorageError(null);
  }, [scopeId]);

  const rankedIdeas = useMemo(() => rankIdeas(), []);

  const [upiId, setUpiId] = useState("demo@okbank");
  const [amount, setAmount] = useState("499");
  const [copiedUpi, setCopiedUpi] = useState(false);
  const upiLink = buildUpiLink(upiId, parseStrictNumber(amount));

  const [guardKind, setGuardKind] = useState("spend");
  const [guardAmount, setGuardAmount] = useState("15");
  const [guardLimit, setGuardLimit] = useState("10");
  const guardResult = useMemo(
    () => evaluateGuardPreview(guardKind, parseStrictNumber(guardAmount), parseStrictNumber(guardLimit)),
    [guardKind, guardAmount, guardLimit],
  );

  const filteredMemory = useMemo(() => {
    const q = memorySearch.trim().toLowerCase();
    if (!q) return memory.map((item, idx) => ({ item, idx }));
    return memory
      .map((item, idx) => ({ item, idx }))
      .filter((entry) => entry.item.toLowerCase().includes(q));
  }, [memory, memorySearch]);

  const advance = () => {
    if (!scopeId) return;
    setStage((prev) => {
      const next = Math.min(prev + 1, STAGES.length - 1);
      const ok = writeStorageJson(storageKeys(scopeId).stage, next);
      setStorageError(ok ? null : "Could not save pipeline stage to browser storage.");
      return next;
    });
  };

  const resetStage = () => {
    if (!scopeId) return;
    setStage(0);
    const ok = writeStorageJson(storageKeys(scopeId).stage, 0);
    setStorageError(ok ? null : "Could not reset pipeline stage in browser storage.");
  };

  const handleRemember = (event: FormEvent) => {
    event.preventDefault();
    if (!scopeId) return;
    const value = memoryInput.trim();
    if (!value) return;
    setMemory((prev) => {
      const next = [...prev, value];
      const ok = writeStorageJson(storageKeys(scopeId).memory, next);
      setStorageError(ok ? null : "Could not save memory note to browser storage.");
      return next;
    });
    setMemoryInput("");
  };

  const deleteMemory = (index: number) => {
    if (!scopeId) return;
    setMemory((prev) => {
      const next = prev.filter((_, i) => i !== index);
      const ok = writeStorageJson(storageKeys(scopeId).memory, next);
      setStorageError(ok ? null : "Could not delete memory note from browser storage.");
      return next;
    });
  };

  const copyUpi = async () => {
    if (!upiLink || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(upiLink);
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 1500);
    } catch {
      setStorageError("Could not copy UPI link to clipboard.");
    }
  };

  if (!scopeId) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Select a company</CardTitle>
          <CardDescription>
            Choose a company first so Cheapclic Advanced state stays isolated per organization.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Preview workspace for Cost Optimizer, Team of Teams, Income Ideas, Auto Business, UPI
          links, Company Memory, and Security Guard. Demo data only — connect provider keys in{" "}
          <span className="font-mono">packages/cheapclic-advanced/.env.example</span> for live runs.
        </p>
        <Badge variant="outline">Demo mode</Badge>
      </div>

      {storageError ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {storageError}
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Cost Optimizer</CardTitle>
            <CardDescription>
              Selects the lowest-cost model that satisfies your quality floor without silently dropping quality.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="cc-quality">Quality floor</Label>
                <Input
                  id="cc-quality"
                  type="number"
                  min={0}
                  max={1}
                  step="0.01"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cc-tin">Input tokens</Label>
                <Input
                  id="cc-tin"
                  type="number"
                  min={0}
                  step="1000"
                  value={inputTokens}
                  onChange={(e) => setInputTokens(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cc-tout">Output tokens</Label>
                <Input
                  id="cc-tout"
                  type="number"
                  min={0}
                  step="1000"
                  value={outputTokens}
                  onChange={(e) => setOutputTokens(e.target.value)}
                />
              </div>
            </div>
            <div className="rounded-md border border-border bg-muted/40 p-3 font-mono tabular-nums text-xs whitespace-pre-wrap">
              {costPool
                ? `Best: ${costPool[0].id} — $${costPool[0].cost.toFixed(4)} (quality ${costPool[0].quality})` +
                  (costPool.length > 1
                    ? `\nAlternatives: ${costPool
                        .slice(1)
                        .map((m) => `${m.id} $${m.cost.toFixed(4)}`)
                        .join(", ")}`
                    : "")
                : "No model meets the requested quality floor. Enter valid numbers (quality 0–1) or lower the floor."}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Team of Teams</CardTitle>
            <CardDescription>
              Sample org hierarchy with per-agent monthly budget caps.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TeamTree node={TEAM} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Income Ideas Ranking</CardTitle>
            <CardDescription>
              Weighted by demand (35%), margin (30%), speed (20%), and low competition (15%).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              {rankedIdeas.map((idea) => (
                <li key={idea.title}>
                  <span className="font-medium">{idea.title}</span>{" "}
                  <span className="font-mono tabular-nums text-xs text-muted-foreground">
                    score {idea.score.toFixed(2)}
                  </span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Auto Business Pipeline</CardTitle>
            <CardDescription>
              Track company-scoped demo stage transitions from idea through reporting.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {STAGES.map((s, i) => (
                <span key={s} className="flex items-center gap-1.5">
                  <Badge
                    variant={i === stage ? "default" : "secondary"}
                    aria-current={i === stage ? "step" : undefined}
                  >
                    {s}
                  </Badge>
                  {i < STAGES.length - 1 ? <span aria-hidden className="text-muted-foreground">→</span> : null}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={advance} disabled={stage >= STAGES.length - 1}>
                Next stage
              </Button>
              <Button type="button" variant="outline" onClick={resetStage} disabled={stage === 0}>
                Reset
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Payment — UPI Link</CardTitle>
            <CardDescription>
              Generate a validated INR UPI deep link for checkout previews.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cc-upi-id">UPI ID</Label>
                <Input
                  id="cc-upi-id"
                  type="text"
                  placeholder="yourname@okbank"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cc-upi-amount">Amount (INR)</Label>
                <Input
                  id="cc-upi-amount"
                  type="number"
                  min={0.01}
                  step="0.01"
                  placeholder="Amount (INR)"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>
            </div>
            {upiLink ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 p-3">
                <a
                  href={upiLink}
                  className="break-all font-mono text-xs text-primary underline underline-offset-4"
                >
                  {upiLink}
                </a>
                <Button type="button" variant="outline" size="sm" onClick={copyUpi}>
                  {copiedUpi ? "Copied" : "Copy URI"}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-destructive">
                Enter a valid UPI ID and an amount of at least 0.01 INR.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Security Guard Policy Simulator</CardTitle>
            <CardDescription>
              Preview fail-closed approval rules for agent actions.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="cc-guard-kind">Action kind</Label>
                <select
                  id="cc-guard-kind"
                  value={guardKind}
                  onChange={(e) => setGuardKind(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-base md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="read">read</option>
                  <option value="write">write</option>
                  <option value="spend">spend</option>
                  <option value="delete">delete</option>
                  <option value="send_external">send_external</option>
                  <option value="computer">computer</option>
                  <option value="voice">voice</option>
                  <option value="video">video</option>
                  <option value="shell">shell (unknown)</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cc-guard-amount">Amount (USD)</Label>
                <Input
                  id="cc-guard-amount"
                  type="number"
                  min={0}
                  step="0.01"
                  value={guardAmount}
                  onChange={(e) => setGuardAmount(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cc-guard-limit">Spend cap (USD)</Label>
                <Input
                  id="cc-guard-limit"
                  type="number"
                  min={0}
                  step="0.01"
                  value={guardLimit}
                  onChange={(e) => setGuardLimit(e.target.value)}
                />
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Badge variant={guardResult.allowed ? "default" : "destructive"}>
                {guardResult.allowed ? "Allowed" : "Approval required"}
              </Badge>
              <span className="text-muted-foreground">{guardResult.reason}</span>
            </div>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>Company Memory (Demo)</CardTitle>
            <CardDescription>
              Company-scoped notes stored locally in your browser with search and delete controls.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleRemember} className="flex flex-wrap items-end gap-3">
              <div className="min-w-60 flex-1 space-y-1.5">
                <Label htmlFor="cc-memory-note">Memory note</Label>
                <Input
                  id="cc-memory-note"
                  type="text"
                  placeholder="Add a fact or instruction note"
                  value={memoryInput}
                  onChange={(e) => setMemoryInput(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={!memoryInput.trim()}>
                Save note
              </Button>
              <div className="min-w-48 space-y-1.5">
                <Label htmlFor="cc-memory-search">Filter notes</Label>
                <Input
                  id="cc-memory-search"
                  type="search"
                  placeholder="Search saved notes"
                  value={memorySearch}
                  onChange={(e) => setMemorySearch(e.target.value)}
                />
              </div>
            </form>

            {filteredMemory.length > 0 ? (
              <ul className="divide-y divide-border rounded-md border border-border">
                {filteredMemory.map(({ item, idx }) => (
                  <li key={`${idx}-${item}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="break-words">{item}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteMemory(idx)}
                      aria-label={`Delete memory note ${item}`}
                    >
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {memory.length === 0 ? "No saved notes for this company yet." : "No notes match that filter."}
              </p>
            )}

            <p className="text-xs text-muted-foreground">
              Full implementations for Self-Improving Lessons, Multi-Model Debate, Guarded
              Computer/Voice/Video Drivers, and HMAC-verified Razorpay/Stripe webhooks live in{" "}
              <span className="font-mono">packages/cheapclic-advanced/src/</span>.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
