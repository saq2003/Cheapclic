/** Computer control hooks (Feature 5) + Voice/video hooks (Feature 8).
 *  Interfaces only: real browser/voice drivers plug in here.
 *  Every action is approval-gated by the Security Guard before running. */
export interface ComputerAction { kind: "open_url" | "click" | "type" | "extract"; target: string; value?: string }
export interface ComputerDriver { run(action: ComputerAction): Promise<{ ok: boolean; detail: string }> }
export interface VoiceDriver {
  transcribe(audioRef: string): Promise<string>;
  speak(text: string): Promise<{ audioRef: string }>;
}
export interface VideoDriver { startSession(): Promise<{ sessionId: string }>; stopSession(id: string): Promise<void> }
