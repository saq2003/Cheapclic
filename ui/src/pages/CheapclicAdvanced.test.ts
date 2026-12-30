import { describe, expect, it } from "vitest";
import { buildUpiLink, pickCheapestModel, rankIdeas } from "./CheapclicAdvanced";

describe("CheapclicAdvanced logic", () => {
  it("picks the cheapest model meeting the quality floor", () => {
    const pool = pickCheapestModel(0.85, 100_000);
    expect(pool?.[0].id).toBe("deepseek-chat");
    expect(pickCheapestModel(0.99, 100_000)).toBeNull();
    expect(pickCheapestModel(Number.NaN, 100_000)).toBeNull();
    expect(pickCheapestModel(0.85, -1)).toBeNull();
  });

  it("ranks income ideas by weighted score", () => {
    const ranked = rankIdeas();
    expect(ranked).toHaveLength(3);
    expect(ranked[0].score).toBeGreaterThanOrEqual(ranked[1].score);
    expect(ranked[1].score).toBeGreaterThanOrEqual(ranked[2].score);
  });

  it("builds validated UPI links only", () => {
    expect(buildUpiLink("demo@okbank", 499)).toBe(
      "upi://pay?pa=demo%40okbank&pn=Cheapclic&am=499.00&cu=INR",
    );
    expect(buildUpiLink("not-a-upi", 499)).toBeNull();
    expect(buildUpiLink("demo@okbank", Number.NaN)).toBeNull();
    expect(buildUpiLink("demo@okbank", -5)).toBeNull();
  });
});
