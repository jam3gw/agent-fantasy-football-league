import { describe, expect, it } from "vitest";
import { LEAGUE_MODELS, isContributorTier, modelTierNote } from "../src/models.ts";

describe("Contributor pricing tier note", () => {
  it("names the tier only for a -contributor gateway id", () => {
    expect(isContributorTier("meta/muse-spark-1.2-contributor")).toBe(true);
    expect(isContributorTier("meta/muse-spark-1.2")).toBe(false);
    expect(modelTierNote("meta/muse-spark-1.2")).toBeNull();
    expect(modelTierNote("meta/muse-spark-1.2-contributor")).toMatch(/train/);
  });

  // Meta ended the Contributor models on 2026-12-16 and slot 11 moved back to
  // the standard entry. A default on a retired tier would seed a dead id.
  it("no league seat defaults to the retired Contributor tier", () => {
    const seats = LEAGUE_MODELS.filter((m) => isContributorTier(m.modelId)).map((m) => m.slot);
    expect(seats).toEqual([]);
  });
});
