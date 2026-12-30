import { describe, expect, it } from "vitest";
import {
  buildUpiLink,
  evaluateGuardPreview,
  parseStrictNumber,
  pickCheapestModel,
  rankIdeas,
  validateStoredMemory,
  validateStoredStage,
} from "./CheapclicAdvanced";

describe("CheapclicAdvanced logic", () => {
  it("parses numeric strings strictly without coercing blanks to zero", () => {
    expect(Number.isNaN(parseStrictNumber(""))).toBe(true);
    expect(Number.isNaN(parseStrictNumber("   "))).toBe(true);
    expect(parseStrictNumber("0.85")).toBe(0.85);
    expect(parseStrictNumber("0")).toBe(0);
  });

  it("picks the cheapest model meeting the quality floor", () => {
    const pool = pickCheapestModel(0.85, 100_000);
    expect(pool?.[0].id).toBe("deepseek-chat");
    expect(pickCheapestModel(0.99, 100_000)).toBeNull();
    expect(pickCheapestModel(Number.NaN, 100_000)).toBeNull();
    expect(pickCheapestModel(-0.1, 100_000)).toBeNull();
    expect(pickCheapestModel(1.1, 100_000)).toBeNull();
    expect(pickCheapestModel(0.85, -1)).toBeNull();
    expect(pickCheapestModel(0.85, 100_000, -10)).toBeNull();
  });

  it("ranks income ideas by weighted score", () => {
    const ranked = rankIdeas();
    expect(ranked).toHaveLength(3);
    expect(ranked[0].score).toBeGreaterThanOrEqual(ranked[1].score);
    expect(ranked[1].score).toBeGreaterThanOrEqual(ranked[2].score);
  });

  it("builds validated UPI links only and rejects sub-paisa amounts", () => {
    expect(buildUpiLink("demo@okbank", 499)).toBe(
      "upi://pay?pa=demo%40okbank&pn=Cheapclic&am=499.00&cu=INR",
    );
    expect(buildUpiLink("not-a-upi", 499)).toBeNull();
    expect(buildUpiLink("demo@okbank@evil", 499)).toBeNull();
    expect(buildUpiLink("demo@okbank", Number.NaN)).toBeNull();
    expect(buildUpiLink("demo@okbank", -5)).toBeNull();
    expect(buildUpiLink("demo@okbank", 0.001)).toBeNull();
  });

  it("validates stored stage and memory payloads safely", () => {
    expect(validateStoredStage("abc")).toBe(0);
    expect(validateStoredStage(Number.NaN)).toBe(0);
    expect(validateStoredStage(99)).toBe(4);
    expect(validateStoredStage(-3)).toBe(0);
    expect(validateStoredStage(2)).toBe(2);
    expect(validateStoredMemory({})).toEqual([]);
    expect(validateStoredMemory(["keep", "", 42, "also"])).toEqual(["keep", "also"]);
  });

  it("evaluates Security Guard preview fail-closed", () => {
    expect(evaluateGuardPreview("read", 0, 10).allowed).toBe(true);
    expect(evaluateGuardPreview("spend", 5, 10).allowed).toBe(true);
    expect(evaluateGuardPreview("spend", 15, 10).allowed).toBe(false);
    expect(evaluateGuardPreview("spend", Number.NaN, 10).allowed).toBe(false);
    expect(evaluateGuardPreview("delete", 0, 10).allowed).toBe(false);
    expect(evaluateGuardPreview("shell", 0, 10).allowed).toBe(false);
  });
});
