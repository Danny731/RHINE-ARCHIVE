import { describe, it, expect } from "vitest";
import { findSpanMatches, searchPageItems } from "./search";

describe("cross-span PDF search", () => {
  it("finds multiple occurrences within a single span and across page items", () => {
    const spans = [
      "The dot product of two perpendicular vectors.",
      "Another perpendicular example.",
    ];
    const result = findSpanMatches(spans, "perpendicular");
    expect(result.matchSpans).toEqual([[0], [1]]);
    expect([...result.hitSpans]).toEqual([0, 1]);

    const repeated = findSpanMatches(
      ["alpha beta alpha gamma alpha"],
      "alpha",
    );
    expect(repeated.matchSpans).toEqual([[0], [0], [0]]);

    const page = searchPageItems(
      ["alpha beta alpha", "gamma alpha"],
      "alpha",
    );
    expect(page.count).toBe(3);
    expect(page.snippets).toHaveLength(3);
  });

  it("matches English phrases split across spans and kerning-split words", () => {
    const phrase = findSpanMatches(["The dot", "product is zero"], "dot product");
    expect(phrase.matchSpans).toEqual([[0, 1]]);
    expect([...phrase.hitSpans]).toEqual([0, 1]);

    const kerned = findSpanMatches(["V", "ectors in space"], "vectors");
    expect(kerned.matchSpans).toEqual([[0, 1]]);
    expect([...kerned.hitSpans]).toEqual([0, 1]);
  });

  it("matches CJK text split across spans without requiring inserted spaces", () => {
    const cjk = findSpanMatches(["线性", "代数", "与矩阵"], "线性代数");
    expect(cjk.matchSpans).toEqual([[0, 1]]);
    expect([...cjk.hitSpans]).toEqual([0, 1]);
  });

  it("does not produce false positives across word boundaries", () => {
    const miss = findSpanMatches(["macaroni"], "a car");
    expect(miss.matchSpans).toEqual([]);
    expect(miss.hitSpans.size).toBe(0);

    const pageMiss = searchPageItems(["macaroni"], "a car");
    expect(pageMiss.count).toBe(0);
    expect(pageMiss.snippet).toBe("");
  });
});
