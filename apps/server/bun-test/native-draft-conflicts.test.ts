import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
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
      const consultation = await api.startConsultation({ patientId: patient.id });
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
      await api.expectStatus(200, path, "DELETE", { expectedRevision: original.revision });
      const replacement = await save("Segundo");
      await api.expectStatus(409, path, "PATCH", body("Atrasado", original.revision));
      await api.expectStatus(409, path, "DELETE", { expectedRevision: original.revision });
      expect(await (await api.send(path)).json()).toEqual({ draft: replacement });
    } finally {
      await api.close();
    }
  },
);
