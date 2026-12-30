import { Schema } from "effect";
import type { Hono } from "hono";
import { clinicalReferenceQuerySchema } from "@pluma/contracts/clinical-reference";
import { cidReferences, source, filterReferences } from "./domain/reference-catalog";
import {
  medicationCatalogNotice,
  searchMedicationPresentations,
} from "@pluma/server-runtime/prescription-safety";
import type { NativeClinicalRunner } from "./native-clinical-routes";
export function registerNativeReferenceRoutes(app: Hono, run: NativeClinicalRunner): void {
  app.post("/api/clinical-references/cid/search", async (c) => {
    const input = Schema.decodeUnknownSync(clinicalReferenceQuerySchema)(await c.req.json());
    return c.json(
      await run(c, "records:read", () => ({
        items: filterReferences(cidReferences, input.search).slice(0, input.limit),
        source,
      })),
    );
  });
  app.post("/api/clinical-references/medications/search", async (c) => {
    const input = Schema.decodeUnknownSync(clinicalReferenceQuerySchema)(await c.req.json());
    return c.json(
      await run(c, "records:read", () => ({
        items: searchMedicationPresentations(input.search, input.limit),
        source: medicationCatalogNotice,
      })),
    );
  });
}
