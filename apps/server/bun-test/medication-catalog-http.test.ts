import { expect, test } from "bun:test";
import { Schema } from "effect";
import { medicationReferenceListOutputSchema } from "@pluma/contracts/clinical-reference";
import { createNativeHttpFixture } from "./native-http-helpers";

test("the actual authenticated reference endpoint exposes curated presentations but never prescribes", async () => {
  const api = await createNativeHttpFixture();
  try {
    const path = "/api/clinical-references/medications/search";
    const unauthorized = await api.send(path, "POST", { search: "Novalgina" }, "");
    expect([401, 403]).toContain(unauthorized.status);
    const response = await api.send(path, "POST", { search: "Novalgina gotas", limit: 5 });
    expect(response.status).toBe(200);
    const parsed = Schema.decodeUnknownSync(medicationReferenceListOutputSchema, {
      onExcessProperty: "error",
    })(await response.json());
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.presentationId).toBe("novalgina-drops-500");
    expect(parsed.items[0]?.ingredients[0].strength).toMatchObject({
      value: "500",
      unit: "mg",
      per: "mL",
    });
    expect(parsed.items[0]?.source.url).toStartWith("https://");
    expect(parsed.items[0]).not.toHaveProperty("commonDose");
    expect(parsed.items[0]).not.toHaveProperty("frequency");
    expect(parsed.source).toContain("Concentração não é dose prescrita");
    const unknown = await api.send(path, "POST", { search: "ONG_SINTETICA_INEXISTENTE", limit: 5 });
    expect(unknown.status).toBe(200);
    expect(
      Schema.decodeUnknownSync(medicationReferenceListOutputSchema)(await unknown.json()).items,
    ).toEqual([]);
  } finally {
    await api.close();
  }
}, 20000);
