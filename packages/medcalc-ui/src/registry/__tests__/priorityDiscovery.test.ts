import { describe, expect, it } from "bun:test";
import {
  CATALOG,
  getFuzzySearchStatus,
  loadFuzzySearch,
  searchCatalog,
  subscribeFuzzySearchReady,
} from "../catalog";

const search = (query: string) => searchCatalog(CATALOG, { search: query, category: null });

describe("priority instrument destinations", () => {
  it("opens every priority destination directly without approximate fallback or duplicate parents", () => {
    for (const [query, key] of [
      ["CKD-EPI 2021", "renal-function-and-dosing/clearance-de-creatinina-ckd-epi"],
      ["Cockcroft-Gault", "renal-function-and-dosing/renal-drug-dosing"],
      ["dose prescrita para mL/h", "infusion-conversions/conversao-entre-mcg-kg-min-e-ml-h"],
      ["sódio corrigido hiperglicemia Katz", "acid-base-oxygenation/sodium-katz"],
      ["ânion gap corrigido albumina", "acid-base-oxygenation/corrected-anion-gap"],
      ["fórmula de Winter", "acid-base-oxygenation/interpretador-de-gasometria-arterial"],
      ["HEART", "acute-coronary-syndrome-risk/heart-score"],
      ["Wells TEP", "vte-pe-risk/wells-pe"],
      ["Wells TVP", "vte-pe-risk/wells-dvt"],
      ["PSI PORT", "pneumonia-severity/pneumonia-disposition"],
      ["Glasgow-Blatchford", "upper-gi-bleeding-risk/upper-gi-bleed"],
      ["Padua", "vte-pe-risk/padua"],
      ["CHA2DS2-VA", "atrial-fibrillation-risk/chads-vasc"],
      ["QTc", "qtc-arrhythmia-risk/qtc"],
    ] as const) {
      expect(search(query)[0]?.entry.key, query).toBe(key);
      expect(search(query)[0]?.approximate, query).toBe(false);
    }

    expect(search("Wells").map(({ entry }) => entry.key)).toEqual([
      "vte-pe-risk/wells-pe",
      "vte-pe-risk/wells-dvt",
    ]);
  });

  it("tracks fuzzy chunk load failure distinctly and recovers on retry", async () => {
    const statuses: string[] = [];
    const unsubscribe = subscribeFuzzySearchReady(() => {
      statuses.push(getFuzzySearchStatus());
    });
    try {
      expect(getFuzzySearchStatus()).toBe("idle");
      await expect(
        loadFuzzySearch(() => Promise.reject(new Error("chunk failed"))),
      ).rejects.toThrow("chunk failed");
      expect(getFuzzySearchStatus()).toBe("failed");
      await loadFuzzySearch();
      expect(getFuzzySearchStatus()).toBe("ready");
      expect(statuses).toEqual(["loading", "failed", "loading", "ready"]);
    } finally {
      unsubscribe();
    }
  });

  it("does not suggest a different cardiovascular equation for PREVENT", async () => {
    await loadFuzzySearch();
    for (const query of ["PREVENT", "prevent", "PREVENT-ASCVD", "PREVENT ASCVD 10 anos"]) {
      expect(search(query), query).toEqual([]);
    }
  });
});
