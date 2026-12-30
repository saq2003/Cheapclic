/**
 * Computer control hooks (Feature 5) + Voice/video hooks (Feature 8).
 * Includes discriminated-union action contracts, SecurityGuard-enforcing
 * wrappers, and deterministic mock drivers for tests/demo mode.
 */
import type { SecurityGuard } from "./security-guard.ts";

export type ComputerAction =
  | { kind: "open_url"; url: string; timeoutMs?: number }
  | { kind: "click"; target: string; timeoutMs?: number }
  | { kind: "type"; target: string; value: string; timeoutMs?: number }
  | { kind: "extract"; target: string; timeoutMs?: number }
  | { kind: "scroll"; direction: "up" | "down"; pixels?: number }
  | { kind: "press_key"; key: string }
  | { kind: "wait"; durationMs: number }
  | { kind: "screenshot"; label?: string };

export interface ComputerResult {
  ok: boolean;
  detail: string;
  data?: unknown;
}

export interface ComputerDriver {
  run(action: ComputerAction): Promise<ComputerResult>;
}

export interface VoiceOptions {
  language?: string;
  mimeType?: string;
  voiceId?: string;
}

export interface VoiceDriver {
  transcribe(audioRef: string, opts?: VoiceOptions): Promise<string>;
  speak(text: string, opts?: VoiceOptions): Promise<{ audioRef: string }>;
}

export interface VideoSessionOptions {
  label?: string;
  maxDurationSec?: number;
}

export interface VideoDriver {
  startSession(opts?: VideoSessionOptions): Promise<{ sessionId: string }>;
  stopSession(id: string): Promise<void>;
}

export class GuardedComputerDriver implements ComputerDriver {
  private readonly inner: ComputerDriver;
  private readonly guard: SecurityGuard;
  private readonly agentId: string;

  constructor(inner: ComputerDriver, guard: SecurityGuard, agentId = "computer-driver") {
    this.inner = inner;
    this.guard = guard;
    this.agentId = agentId;
  }

  async run(action: ComputerAction, approvalToken?: string): Promise<ComputerResult> {
    const req = {
      agentId: this.agentId,
      kind: "computer" as const,
      description: `computer:${action.kind}`,
      ...(action.kind === "open_url" ? { targetUrl: action.url } : {}),
    };
    const ok = approvalToken
      ? this.guard.verifyAndConsumeApproval(approvalToken, req)
      : this.guard.check(req).allowed;
    if (!ok) {
      throw new Error(`security guard blocked computer action: ${action.kind}`);
    }
    return this.inner.run(action);
  }
}

export class GuardedVoiceDriver implements VoiceDriver {
  private readonly inner: VoiceDriver;
  private readonly guard: SecurityGuard;
  private readonly agentId: string;

  constructor(inner: VoiceDriver, guard: SecurityGuard, agentId = "voice-driver") {
    this.inner = inner;
    this.guard = guard;
    this.agentId = agentId;
  }

  private assertAuthorized(description: string, approvalToken?: string): void {
    const req = { agentId: this.agentId, kind: "voice" as const, description };
    const ok = approvalToken
      ? this.guard.verifyAndConsumeApproval(approvalToken, req)
      : this.guard.check(req).allowed;
    if (!ok) throw new Error(`security guard blocked voice action: ${description}`);
  }

  async transcribe(audioRef: string, opts?: VoiceOptions, approvalToken?: string): Promise<string> {
    this.assertAuthorized("voice:transcribe", approvalToken);
    return this.inner.transcribe(audioRef, opts);
  }

  async speak(text: string, opts?: VoiceOptions, approvalToken?: string): Promise<{ audioRef: string }> {
    this.assertAuthorized("voice:speak", approvalToken);
    return this.inner.speak(text, opts);
  }
}

export class GuardedVideoDriver implements VideoDriver {
  private readonly inner: VideoDriver;
  private readonly guard: SecurityGuard;
  private readonly agentId: string;

  constructor(inner: VideoDriver, guard: SecurityGuard, agentId = "video-driver") {
    this.inner = inner;
    this.guard = guard;
    this.agentId = agentId;
  }

  private assertAuthorized(description: string, approvalToken?: string): void {
    const req = { agentId: this.agentId, kind: "video" as const, description };
    const ok = approvalToken
      ? this.guard.verifyAndConsumeApproval(approvalToken, req)
      : this.guard.check(req).allowed;
    if (!ok) throw new Error(`security guard blocked video action: ${description}`);
  }

  async startSession(opts?: VideoSessionOptions, approvalToken?: string): Promise<{ sessionId: string }> {
    this.assertAuthorized("video:startSession", approvalToken);
    return this.inner.startSession(opts);
  }

  async stopSession(id: string, approvalToken?: string): Promise<void> {
    this.assertAuthorized("video:stopSession", approvalToken);
    return this.inner.stopSession(id);
  }
}

export class MockComputerDriver implements ComputerDriver {
  readonly history: ComputerAction[] = [];
  async run(action: ComputerAction): Promise<ComputerResult> {
    this.history.push(action);
    return { ok: true, detail: `[MOCK] ${action.kind}`, data: { mock: true, action } };
  }
}

export class MockVoiceDriver implements VoiceDriver {
  async transcribe(audioRef: string): Promise<string> {
    if (!audioRef.trim()) throw new Error("audioRef required");
    return `[MOCK transcript of ${audioRef}]`;
  }
  async speak(text: string): Promise<{ audioRef: string }> {
    if (!text.trim()) throw new Error("text required");
    return { audioRef: `mock://audio/${encodeURIComponent(text.slice(0, 32))}` };
  }
}

export class MockVideoDriver implements VideoDriver {
  private seq = 0;
  readonly active = new Set<string>();
  async startSession(): Promise<{ sessionId: string }> {
    this.seq += 1;
    const sessionId = `mock_vid_${this.seq}`;
    this.active.add(sessionId);
    return { sessionId };
  }
  async stopSession(id: string): Promise<void> {
    this.active.delete(id);
  }
}
