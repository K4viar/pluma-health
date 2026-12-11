import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  consultationOutputSchema,
  encounterDraftOutputSchema,
  clinicalFormDraftOutputSchema,
} from "@pluma/contracts/consultation";
import { createNativeHttpFixture } from "./native-http-helpers";

test.each(["draft", "form-drafts/vitals"])(
  "a stale editor cannot save or discard a replacement %s",
  async (kind) => {
    const api = await createNativeHttpFixture();
    try {
      const patient = await api.patient();
      const start = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
      const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
        await start.json(),
      );
      const path = "/api/consultations/" + consultation.id + "/" + kind;
      const body = (title: string, expectedRevision: unknown) =>
        kind === "draft"
          ? {
              title,
              expectedRevision,
              consultationDate: consultation.consultationDate,
              assessment: "",
              plan: "",
              reasonForEncounter: "",
              richTextContentJson: { type: "doc", content: [] },
            }
          : { expectedRevision, payload: { title } };
      const save = async (title: string) => {
        const response = await api.send(path, "PATCH", body(title, null));
        expect(response.status).toBe(200);
        const json: unknown = await response.json();
        const { draft } =
          kind === "draft"
            ? Schema.decodeUnknownSync(encounterDraftOutputSchema)(json)
            : Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(json);
        if (!draft) throw new Error("Expected saved draft");
        return draft;
      };
      const original = await save("Primeiro");
      expect((await api.send(path, "DELETE", { expectedRevision: original.revision })).status).toBe(
        200,
      );
      const replacement = await save("Segundo");
      expect((await api.send(path, "PATCH", body("Atrasado", original.revision))).status).toBe(409);
      expect((await api.send(path, "DELETE", { expectedRevision: original.revision })).status).toBe(
        409,
      );
      expect(await (await api.send(path)).json()).toEqual({ draft: replacement });
    } finally {
      await api.close();
    }
  },
);
