import { letterheadSchema } from "@pluma/contracts/clinical/encounter-documents";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  documentLayoutListSchema,
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  documentOutputSchema,
  type PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { createNativeHttpFixture } from "./native-http-helpers";
const syntheticProfile = {
  crmNumber: "123456",
  crmUf: "SP",
  rqe: { kind: "none_declared" },
  phone: "00000000000",
  email: null,
  address: "Endereço profissional exclusivamente sintético",
} as const;
async function json(response: Response, status: number) {
  const body: unknown = await response.json();
  expect({ status: response.status, body }).toEqual({ status, body });
  return body;
}
test("authorized lightweight decorative letterhead selection is frozen into review and new output; stale or unselected layout cannot be substituted", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    await json(
      await api.send("/api/auth/profile", "PATCH", {
        professionalDocumentProfile: syntheticProfile,
      }),
      200,
    );
    const makeLayout = async (name: string, sharedWithClinic: boolean) => {
      const response = await api.send("/api/letterheads", "POST", {
        name,
        clinicName: "Clínica sintética",
        marginMm: 18,
        sharedWithClinic,
        physicianName: "NOME NÃO REVISADO",
        crmUf: "CRM NÃO REVISADO",
        headerSubtitle: "TEXTO LIVRE NÃO REVISADO",
        footerText: "RODAPÉ NÃO REVISADO",
      });
      expect(response.status).toBe(201);
      return Schema.decodeUnknownSync(Schema.Struct({ letterhead: letterheadSchema }))(
        await response.json(),
      ).letterhead.id;
    };
    const firstId = await makeLayout("Modelo sintético compartilhado", true);
    const privateId = await makeLayout("Modelo sintético privado", false);
    const list = async (cookie?: string) =>
      Schema.decodeUnknownSync(documentLayoutListSchema)(
        await json(await api.send("/api/letterheads?view=review", "GET", undefined, cookie), 200),
      ).letterheads;
    const layouts = await list();
    const selected = layouts.find((item) => item.letterheadId === firstId);
    if (!selected) throw Error("Missing decorative layout");
    const privateLayout = layouts.find((item) => item.letterheadId === privateId);
    if (!privateLayout) throw Error("Missing own private layout");
    expect(Object.keys(selected).toSorted()).toEqual(
      ["clinicName", "hasLogo", "letterheadId", "marginMm", "name", "sourceHead"].toSorted(),
    );
    const password = crypto.randomUUID();
    const other = await api.send("/api/users", "POST", {
      name: "Outra médica sintética",
      email: "other-layout@example.invalid",
      password,
      role: "clinician",
    });
    expect(other.ok).toBe(true);
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: "other-layout@example.invalid", password },
      "",
    );
    const cookie = login.headers
      .getSetCookie()
      .map((s) => s.split(";")[0])
      .join("; ");
    expect(login.ok).toBe(true);
    expect((await list(cookie)).map((item) => item.letterheadId)).toContain(firstId);
    expect((await list(cookie)).map((item) => item.letterheadId)).not.toContain(privateId);
    const base: PrepareDocumentReview = {
      target: { operation: "create" },
      editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
      mode: "paper",
      identityCheck: {
        patient: {
          expectedDemographicsHead: patient.revision.head,
          photoIdentityChecked: true,
          cpfChecked: true,
        },
        requester: { kind: "self" },
      },
      content: {
        kind: "examRequest",
        purpose: {
          kind: "exam_request",
          diagnosisDisclosure: { kind: "absent" },
          minimumNecessaryConfirmed: true,
        },
        requestedExams: ["EXAME SINTÉTICO"],
        clinicalIndication: "INDICAÇÃO SINTÉTICA",
        notes: "",
        outsideEncounterReason: "Registro sintético avulso.",
      },
    };
    for (const head of [privateLayout.sourceHead, "a".repeat(43)]) {
      const foreign = await api.send(
        "/api/document-reviews/prepare",
        "POST",
        {
          ...base,
          letterheadId: privateLayout.letterheadId,
          expectedLetterheadSourceHead: head,
        },
        cookie,
      );
      expect(foreign.status, await foreign.clone().text()).toBe(404);
    }
    const prepare = async (layout: typeof selected | undefined) =>
      Schema.decodeUnknownSync(documentReviewResultSchema)(
        await json(
          await api.send("/api/document-reviews/prepare", "POST", {
            ...base,
            ...(layout
              ? {
                  letterheadId: layout.letterheadId,
                  expectedLetterheadSourceHead: layout.sourceHead,
                }
              : {}),
          }),
          200,
        ),
      );
    expect((await prepare(undefined)).snapshot.layout).toBeUndefined();
    expect(
      (
        await api.send("/api/document-reviews/prepare", "POST", {
          ...base,
          letterheadId: selected.letterheadId,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api.send("/api/document-reviews/prepare", "POST", {
          ...base,
          mode: "clinical_record",
          letterheadId: selected.letterheadId,
          expectedLetterheadSourceHead: selected.sourceHead,
        })
      ).status,
    ).toBe(400);
    const reviewed = await prepare(selected);
    if (reviewed.status !== "reviewable") throw Error(JSON.stringify(reviewed.issues));
    expect(reviewed.snapshot.layout).toEqual(selected);
    const edit = await api.send("/api/letterheads/" + selected.letterheadId, "PATCH", {
      marginMm: 22,
    });
    expect(edit.status).toBe(200);
    expect(
      (
        await api.send("/api/document-reviews/confirm", "POST", {
          kind: "examRequest",
          reviewId: reviewed.reviewId,
          requestId: crypto.randomUUID(),
          approved: true,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await api.send("/api/document-reviews/prepare", "POST", {
          ...base,
          letterheadId: selected.letterheadId,
          expectedLetterheadSourceHead: selected.sourceHead,
        })
      ).status,
    ).toBe(409);
    const latest = (await list()).find((item) => item.letterheadId === selected.letterheadId);
    if (!latest) throw Error("Updated decorative layout missing");
    expect(latest.sourceHead).not.toBe(selected.sourceHead);
    const fresh = await prepare(latest);
    if (fresh.status !== "reviewable") throw Error(JSON.stringify(fresh.issues));
    const issued = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await json(
        await api.send("/api/document-reviews/confirm", "POST", {
          kind: "examRequest",
          reviewId: fresh.reviewId,
          requestId: crypto.randomUUID(),
          approved: true,
        }),
        201,
      ),
    );
    expect(issued.entity.issue?.layout).toEqual(latest);
    const outputRequest = {
      kind: "examRequest",
      sourceId: issued.entity.id,
      patientId: patient.id,
      expectedSourceHead: issued.sourceHead,
    };
    const output = Schema.decodeUnknownSync(documentOutputSchema)(
      await json(await api.send("/api/document-output", "POST", outputRequest), 200),
    );
    if (output.status !== "paper")
      throw Error("Expected approved paper: " + JSON.stringify(output));
    expect(output.marginMm).toBe(22);
    expect(output.text).toContain("Clínica sintética");
    expect(output.text).not.toContain("NÃO REVISADO");
    await json(
      await api.send("/api/letterheads/" + latest.letterheadId, "PATCH", { marginMm: 23 }),
      200,
    );
    const staleOutput = Schema.decodeUnknownSync(documentOutputSchema)(
      await json(await api.send("/api/document-output", "POST", outputRequest), 200),
    );
    expect(staleOutput.status).toBe("blocked");
  } finally {
    await api.close();
  }
}, 30000);
