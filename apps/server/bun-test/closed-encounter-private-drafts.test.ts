import { expect, test } from "bun:test";
import {
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocumentResponse,
  readActiveSyntheticEditorScope,
  syntheticExamRequestContent,
} from "../../../quality/fixtures/document-review";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { Schema } from "effect";
import { createNativeHttpFixture } from "./native-http-helpers";

const read = async (response: Response) => {
  expect(response.ok).toBe(true);
  return Schema.decodeUnknownSync(consultationOutputSchema)(await response.json()).consultation;
};

test("closing a consultation preserves each author's private drafts without publishing or reopening them", async () => {
  const api = await createNativeHttpFixture();
  try {
    const account = {
      name: "Autora sintética",
      role: "clinician",
      email: "private-drafts@example.invalid",
      password: "Synthetic_second_author_19",
    };
    expect((await api.send("/api/users", "POST", account)).status).toBe(201);
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: account.email, password: account.password },
      "",
    );
    expect(login.ok).toBe(true);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const patient = await api.patient();
    const started = await read(
      await api.send("/api/consultations/start", "POST", {
        patientId: patient.id,
        aiPreference: "informed",
      }),
    );
    expect(started.aiPreference).toBe("informed");
    expect(started.aiPreferenceRecordedByUserId).toBe(started.createdByUserId);
    const url = "/api/consultations/" + started.id;
    const saved = await read(
      await api.send(url, "PATCH", {
        expectedUpdatedAt: started.updatedAt,
        reasonForEncounter: "Sintético",
        assessment: "Revisado",
        plan: "Retorno",
      }),
    );
    const note = (text: string) => ({
      expectedRevision: null,
      title: text,
      consultationDate: started.consultationDate,
      reasonForEncounter: "",
      assessment: "",
      plan: "",
      richTextContentJson: { type: "doc", content: [] },
    });
    const paths = [
      "/draft",
      "/form-drafts/medicalCertificate",
      "/form-drafts/vitals",
      "/form-drafts/examRequest",
      "/form-drafts/prescription",
    ];
    const bodies = (author: string, suffix: string) =>
      suffix === "/draft"
        ? note(author)
        : { expectedRevision: null, payload: { privateText: author } };
    const authors = ["PRIVATE_AUTHOR_A", "PRIVATE_AUTHOR_B"];
    const drafts = await Promise.all(
      paths.map(async (path) => {
        return Promise.all(
          authors.map(async (name, index) => {
            const result = await api.send(
              url + path,
              "PATCH",
              bodies(name, path),
              index ? cookie : api.cookie,
            );
            expect(result.status).toBe(200);
            return result.json();
          }),
        );
      }),
    );
    const withoutAi = await read(
      await api.send(url, "PATCH", {
        expectedUpdatedAt: saved.updatedAt,
        aiPreference: "declined",
      }),
    );
    expect(withoutAi.aiPreferenceRecordedAt).not.toBe(started.aiPreferenceRecordedAt);
    expect(withoutAi.aiPreference).toBe("declined");
    const peerSend = (path: string, method = "GET", body?: unknown) =>
      api.send(path, method, body, cookie);
    const pendingReview = requireReviewableDocument(
      await prepareSyntheticDocument(peerSend, {
        target: { operation: "create" },
        editorScope: await readActiveSyntheticEditorScope(
          peerSend,
          patient.id,
          started.id,
          "examRequest",
        ),
        mode: "clinical_record",
        content: syntheticExamRequestContent({
          requestedExams: ["Exame fictício"],
          clinicalIndication: "Teste sintético",
        }),
      }),
    );
    const complete = () =>
      api.send(url + "/complete", "POST", { expectedUpdatedAt: withoutAi.updatedAt });
    const first = await read(await complete());
    expect(first.status).toBe("completed");
    expect(await read(await complete())).toEqual(first);
    await Promise.all(
      paths.map(async (path, n) => {
        const responses = await Promise.all(
          [api.cookie, cookie].map(async (credentials, i) => {
            expect(
              await (await api.send(url + path, "GET", undefined, credentials)).json(),
            ).toEqual(drafts[n]?.[i]);
            return api.send(url + path, "PATCH", bodies("UNEXPECTED_WRITE", path), credentials);
          }),
        );
        expect(responses.map((r) => r.status)).toEqual([409, 409]);
      }),
    );
    const emit = await api.send(
      "/api/exam-requests",
      "POST",
      {
        patientId: patient.id,
        consultationId: started.id,
        requestId: crypto.randomUUID(),
        requestedExams: ["Exame fictício"],
        clinicalIndication: "Teste sintético",
        notes: "",
      },
      cookie,
    );
    expect(emit.status).toBe(409);
    expect(
      (
        await confirmSyntheticDocumentResponse(peerSend, pendingReview, {
          requestId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(409);
    const history = await api.send("/api/revisions?entityType=consultation&entityId=" + started.id);
    expect(history.ok).toBe(true);
    const exportResponse = await api.send(
      "/api/exports/patients/" + patient.id + "/chart",
      "POST",
      {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Teste de sigilo dos rascunhos",
      },
    );
    expect(exportResponse.ok).toBe(true);
    const publicRecords = await Promise.all([history, exportResponse].map((r) => r.text()));
    for (const publicRecord of publicRecords)
      for (const author of authors) expect(publicRecord).not.toContain(author);
    expect((await api.send("/api/auth/lock-session", "POST", undefined, cookie)).ok).toBe(true);
    expect((await api.send(url + "/draft", "GET", undefined, cookie)).ok).toBe(false);
  } finally {
    await api.close();
  }
}, 30_000);
