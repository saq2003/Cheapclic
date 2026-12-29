/** Model integration: OpenAI-compatible chat APIs.
 * Keys ONLY from env / constructor config — never hardcode, never commit.
 * Mock mode when no key: deterministic, clearly labelled, for UI/tests. */
import type { ModelOption } from "../cost-optimizer.ts";
import { chooseModel, type TaskProfile } from "../cost-optimizer.ts";
import type { Candidate } from "../multi-model-debate.ts";

export interface ModelProviderConfig {
  id: string; baseUrl: string; apiKey?: string;
  models: ModelOption[]; mock?: boolean;
}
export const PROVIDER_PRESETS: Record<string, {baseUrl:string; envKey:string; models:ModelOption[]}> = {
  openai: { baseUrl:"https://api.openai.com/v1", envKey:"OPENAI_API_KEY", models:[
    {id:"gpt-4o-mini",inputCostPer1M:0.15,outputCostPer1M:0.6,quality:0.82,contextTokens:128000,capabilities:["tools","json","vision"]},
    {id:"gpt-4o",inputCostPer1M:2.5,outputCostPer1M:10,quality:0.93,contextTokens:128000,capabilities:["tools","json","vision"]}]},
  gemini: { baseUrl:"https://generativelanguage.googleapis.com/v1beta/openai", envKey:"GEMINI_API_KEY", models:[
    {id:"gemini-2.0-flash",inputCostPer1M:0.1,outputCostPer1M:0.4,quality:0.84,contextTokens:1000000,capabilities:["tools","json","vision"]}]},
  deepseek: { baseUrl:"https://api.deepseek.com/v1", envKey:"DEEPSEEK_API_KEY", models:[
    {id:"deepseek-chat",inputCostPer1M:0.27,outputCostPer1M:1.1,quality:0.85,contextTokens:64000,capabilities:["tools","json"]}]},
};
export function providerFromEnv(name: keyof typeof PROVIDER_PRESETS, env: Record<string,string|undefined> = (globalThis as any).process?.env ?? {}): ModelProviderConfig {
  const p = PROVIDER_PRESETS[name];
  const apiKey = env[p.envKey];
  return { id:name, baseUrl: env[`${name.toUpperCase()}_BASE_URL`] ?? p.baseUrl, apiKey, models:p.models.map(m=>({...m,capabilities:m.capabilities?[...m.capabilities]:undefined})), mock:!apiKey };
}
export interface ChatResult { modelId:string; text:string; mock:boolean; usage?:{inputTokens?:number;outputTokens?:number} }
export class OpenAICompatibleClient {
  cfg: ModelProviderConfig; fetchFn: typeof fetch;
  constructor(cfg: ModelProviderConfig, fetchFn: typeof fetch = fetch) { this.cfg=cfg; this.fetchFn=fetchFn; }
  get isMock(){ return this.cfg.mock || !this.cfg.apiKey; }
  async chat(modelId:string, prompt:string, system="You are a helpful agent."): Promise<ChatResult> {
    if(!modelId?.trim())throw new Error("modelId required");
    if(!prompt?.trim())throw new Error("prompt required");
    if (this.isMock) return { modelId, mock:true, text:`[MOCK ${this.cfg.id}/${modelId}] ${prompt.slice(0,200)}` };
    const res = await this.fetchFn(`${this.cfg.baseUrl.replace(/\/$/,"")}/chat/completions`, {
      method:"POST",
      headers:{ "content-type":"application/json", authorization:`Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({ model:modelId, messages:[{role:"system",content:system},{role:"user",content:prompt}] }),
    });
    if (!res.ok) throw new Error(`model API ${res.status}: ${(await res.text()).slice(0,300)}`);
    const data:any = await res.json();
    return { modelId, mock:false, text:data.choices?.[0]?.message?.content ?? "",
      usage:{inputTokens:data.usage?.prompt_tokens, outputTokens:data.usage?.completion_tokens} };
  }
  /** Cost-optimizer wired: pick cheapest quality-safe model, then call it. */
  async chatCheapest(prompt:string, task:TaskProfile): Promise<ChatResult & {estimatedCostUsd:number; reason:string}> {
    const choice = chooseModel(this.cfg.models, task);
    if (!choice) throw new Error("no model meets quality floor/budget — relax explicitly");
    const r = await this.chat(choice.model.id, prompt);
    return { ...r, estimatedCostUsd:choice.estimatedCostUsd, reason:choice.reason };
  }
  /** Multi-model debate caller adapter. */
  debateCaller() {
    return async (modelId:string, prompt:string): Promise<Candidate> => {
      const r = await this.chat(modelId, prompt);
      return { modelId, answer:r.text, confidence: r.mock ? 0.5 : 0.8 };
    };
  }
}
