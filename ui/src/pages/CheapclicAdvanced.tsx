import { useEffect, useMemo, useState } from "react";
import { useBreadcrumbs } from "../context/BreadcrumbContext";

/**
 * Cheapclic Advanced — merged into the main Paperclip dashboard.
 *
 * Self-contained on purpose: the logic mirrors packages/cheapclic-advanced
 * (cost optimizer, team of teams, income ideas, auto business, UPI payment,
 * memory) without adding a workspace dependency to the UI package, so the
 * existing app build/lockfile is untouched and nothing can conflict.
 * Demo data only — live model/payment/store calls need the owner's API keys
 * (see packages/cheapclic-advanced/.env.example).
 */

type ModelOption = { id: string; inputPerMillion: number; outputPerMillion: number; quality: number };

const MODELS: ModelOption[] = [
  { id: "gemini-2.0-flash", inputPerMillion: 0.1, outputPerMillion: 0.4, quality: 0.84 },
  { id: "gpt-4o-mini", inputPerMillion: 0.15, outputPerMillion: 0.6, quality: 0.82 },
  { id: "deepseek-chat", inputPerMillion: 0.27, outputPerMillion: 1.1, quality: 0.85 },
  { id: "gpt-4o", inputPerMillion: 2.5, outputPerMillion: 10, quality: 0.93 },
];

export function pickCheapestModel(qualityFloor: number, inputTokens: number, outputTokens = 20_000) {
  if (!Number.isFinite(qualityFloor) || qualityFloor < 0 || qualityFloor > 1) return null;
  if (!Number.isFinite(inputTokens) || inputTokens < 0) return null;
  const pool = MODELS.filter((m) => m.quality >= qualityFloor)
    .map((m) => ({
      ...m,
      cost: (inputTokens / 1e6) * m.inputPerMillion + (outputTokens / 1e6) * m.outputPerMillion,
    }))
    .sort((a, b) => a.cost - b.cost);
  return pool.length ? pool : null;
}

type TeamNode = { name: string; budget: number; children?: TeamNode[] };

const TEAM: TeamNode = {
  name: "CEO Agent",
  budget: 500,
  children: [
    { name: "Business Team", budget: 200, children: [
      { name: "Store Agent", budget: 80 },
      { name: "Ads Agent", budget: 70 },
    ] },
    { name: "Research Team", budget: 150, children: [{ name: "Income Scout", budget: 60 }] },
    { name: "Dev Team", budget: 150, children: [{ name: "Coder Agent", budget: 100 }] },
  ],
};

function TeamTree({ node, depth = 0 }: { node: TeamNode; depth?: number }) {
  return (
    <div>
      <div style={{ marginLeft: depth * 18 }} className="py-0.5">
        • <strong>{node.name}</strong>
        <span className="text-muted-foreground"> — budget ${node.budget}</span>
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

const STAGES = ["idea", "store_built", "products_listed", "selling", "reporting"] as const;

export function buildUpiLink(upiId: string, amount: number): string | null {
  const id = upiId.trim();
  if (!/^[\w.-]{2,}@[a-zA-Z][a-zA-Z0-9.-]*$/.test(id)) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return `upi://pay?pa=${encodeURIComponent(id)}&pn=Cheapclic&am=${amount.toFixed(2)}&cu=INR`;
}

const cardClass = "rounded-xl border border-border bg-card p-5";
const inputClass =
  "rounded-md border border-border bg-background px-2 py-1.5 text-foreground";
const buttonClass =
  "rounded-md bg-foreground px-3 py-1.5 font-medium text-background hover:opacity-90";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function CheapclicAdvanced() {
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => {
    setBreadcrumbs([{ label: "Cheapclic Advanced" }]);
  }, [setBreadcrumbs]);

  const [quality, setQuality] = useState("0.85");
  const [tokens, setTokens] = useState("100000");
  const costPool = useMemo(
    () => pickCheapestModel(Number(quality), Number(tokens)),
    [quality, tokens],
  );

  const [stage, setStage] = useState<number>(() =>
    Math.min(Math.max(loadJson<number>("cheapclic:stage", 0), 0), STAGES.length - 1),
  );
  const advance = () => {
    const next = Math.min(stage + 1, STAGES.length - 1);
    setStage(next);
    try {
      window.localStorage.setItem("cheapclic:stage", JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };

  const [upiId, setUpiId] = useState("demo@okbank");
  const [amount, setAmount] = useState("499");
  const upiLink = buildUpiLink(upiId, Number(amount));

  const [memoryInput, setMemoryInput] = useState("");
  const [memory, setMemory] = useState<string[]>(() => loadJson<string[]>("cheapclic:memory", []));
  const remember = () => {
    const value = memoryInput.trim();
    if (!value) return;
    const next = [...memory, value];
    setMemory(next);
    setMemoryInput("");
    try {
      window.localStorage.setItem("cheapclic:memory", JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl p-6">
      <h1 className="text-section font-semibold tracking-title">⚡ Cheapclic Advanced</h1>
      <p className="mt-1 text-muted-foreground">
        Auto Business · Team of Teams · Cost Optimizer · Income Ideas + sab features — ek hi
        dashboard mein. Demo data hai; API key lagate hi live (packages/cheapclic-advanced).
      </p>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <section className={cardClass}>
          <h2 className="font-semibold">7. Cost Optimizer</h2>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              Quality floor
              <input className={inputClass} type="number" step="0.01" value={quality}
                onChange={(e) => setQuality(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              Input tokens
              <input className={inputClass} type="number" value={tokens}
                onChange={(e) => setTokens(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 whitespace-pre-wrap">
            {costPool
              ? `Best: ${costPool[0].id} — $${costPool[0].cost.toFixed(4)} (quality ${costPool[0].quality})` +
                (costPool.length > 1
                  ? `\nBaaki: ${costPool.slice(1).map((m) => `${m.id} $${m.cost.toFixed(4)}`).join(", ")}`
                  : "")
              : "Koi model quality floor par nahi — floor kam karo ya sahi number daalo"}
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="font-semibold">6. Team of Teams</h2>
          <div className="mt-3">
            <TeamTree node={TEAM} />
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="font-semibold">9. Income Ideas ranking</h2>
          <ol className="mt-3 list-decimal space-y-1 pl-5">
            {rankIdeas().map((idea) => (
              <li key={idea.title}>
                <strong>{idea.title}</strong>
                <span className="text-muted-foreground"> — score {idea.score.toFixed(2)}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className={cardClass}>
          <h2 className="font-semibold">3. Auto Business pipeline</h2>
          <div className="mt-3 flex flex-wrap items-center gap-1">
            {STAGES.map((s, i) => (
              <span key={s} className="flex items-center gap-1">
                <span
                  className={
                    i === stage
                      ? "rounded-full bg-foreground px-2 py-0.5 text-background"
                      : "rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
                  }
                >
                  {s}
                </span>
                {i < STAGES.length - 1 ? <span aria-hidden>→</span> : null}
              </span>
            ))}
          </div>
          <p className="mt-2 text-muted-foreground">
            Demo store: 3 products, orders report module se aata hai.
          </p>
          <button type="button" className={`${buttonClass} mt-3`} onClick={advance}>
            Next stage ▶
          </button>
        </section>

        <section className={cardClass}>
          <h2 className="font-semibold">Payment — UPI</h2>
          <div className="mt-3 flex flex-wrap gap-3">
            <input className={inputClass} placeholder="yourname@okbank" value={upiId}
              onChange={(e) => setUpiId(e.target.value)} />
            <input className={inputClass} type="number" value={amount}
              onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="mt-3 break-all whitespace-pre-wrap">
            {upiLink ?? "Sahi UPI id aur amount daalo"}
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="font-semibold">Memory / baaki features</h2>
          <div className="mt-3 flex flex-wrap gap-3">
            <input className={inputClass} placeholder="Yaad rakhne wali baat" value={memoryInput}
              onChange={(e) => setMemoryInput(e.target.value)} />
            <button type="button" className={buttonClass} onClick={remember}>
              Save
            </button>
          </div>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            {memory.map((item, i) => (
              <li key={`${i}-${item}`}>{item}</li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">
            Self-improving, multi-model debate, security guard, computer/voice hooks — code
            modules mein live hain (packages/cheapclic-advanced/src).
          </p>
        </section>
      </div>
    </div>
  );
}
