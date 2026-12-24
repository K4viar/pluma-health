import { expect, test } from "bun:test";
import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";
import fixture from "./fixtures/synthetic-pades.json";
import { prepareSigningAttempt } from "./signing-review-helpers";
import { Schema } from "effect";
import {
  documentOutputSchema,
  type DocumentOutputInput,
  type DocumentMode,
  type DocumentKind,
} from "@pluma/contracts/clinical/document-review";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  attestSyntheticPatient,
  configureSyntheticProfessional,
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticCertificateContent,
  syntheticExamRequestContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { createNativeHttpFixture } from "./native-http-helpers";

test("formal output gates paper/electronic/internal and freezes companion, issuer, identity and exact revision", async () => {
  const api = await createNativeHttpFixture();
  try {
    const created = await api.send("/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético original",
        documentId: "93541134780",
        dateOfBirth: "1980-01-01",
        sexGender: "not_disclosed",
        address: "Endereço residencial sintético",
      },
    });
    expect(created.status).toBe(201);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
    await configureSyntheticProfessional(api.send, {
      crmNumber: "12345",
      crmUf: "SP",
      rqe: { kind: "number", number: "654" },
      address: "Endereço profissional original",
      phone: "111111111",
      email: null,
    });
    const scope = { kind: "outside" as const, patientId: patient.id, consultationId: null };
    const reason = "Registro sintético fora do atendimento";
    const identity = await attestSyntheticPatient(api.send, patient.id);
    const emit = async (input: Parameters<typeof prepareSyntheticDocument>[1]) => {
      const review = requireReviewableDocument(await prepareSyntheticDocument(api.send, input));
      const warnings = syntheticReviewWarnings(review);
      return confirmSyntheticDocument(api.send, review, {
        requestId: crypto.randomUUID(),
        ...(warnings.length
          ? {
              warningOverride: {
                acknowledged: true,
                reviewedWarnings: warnings,
                reason: "Revisão sintética conferida",
              },
            }
          : {}),
      });
    };
    const output = async (
      kind: DocumentKind,
      sourceId: string,
      sourceHead: string,
      patientId = patient.id,
    ) => {
      const input: DocumentOutputInput = {
        kind,
        sourceId,
        patientId,
        expectedSourceHead: sourceHead,
      };
      const response = await api.send("/api/document-output", "POST", input);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return Schema.decodeUnknownSync(documentOutputSchema)(await response.json());
    };
    const exam = await emit({
      target: { operation: "create" },
      editorScope: scope,
      mode: "paper",
      identityCheck: identity,
      content: syntheticExamRequestContent({
        requestedExams: ["Hemograma"],
        clinicalIndication: "Indicação sintética",
        outsideEncounterReason: reason,
        minimumNecessaryConfirmed: true,
      }),
    });
    const paper = await output("examRequest", exam.entity.id, exam.sourceHead);
    expect(paper).toMatchObject({
      status: "paper",
      title: "Solicitação de exames",
      sourceHead: exam.sourceHead,
    });
    if (paper.status !== "paper") throw Error("Expected ordinary paper");
    expect(paper.text).toContain("Paciente sintético original");
    expect(paper.text).toContain("CRM/SP 12345");
    expect(paper.text).toContain("RQE: 654");
    expect(paper.text).toContain("Hemograma");
    const companion = await emit({
      target: { operation: "create" },
      editorScope: scope,
      mode: "paper",
      identityCheck: {
        ...identity,
        requester: {
          kind: "legal_representative",
          person: { name: "Representante sintético privado", cpf: "12345678909" },
          photoIdentityChecked: true,
          cpfChecked: true,
        },
        subjectCompanion: {
          person: { name: "Acompanhante sintético", cpf: "52998224725" },
          photoIdentityChecked: true,
          cpfChecked: true,
        },
      },
      content: syntheticCertificateContent({
        certificateType: "accompaniment",
        body: "",
        startDate: null,
        durationDays: null,
        purpose: {
          kind: "accompaniment",
          attendanceDate: "2026-12-08",
          durationDays: 1,
        },
        outsideEncounterReason: reason,
      }),
    });
    const companionPaper = await output(
      "medicalCertificate",
      companion.entity.id,
      companion.sourceHead,
    );
    if (companionPaper.status !== "paper") throw Error("Expected companion paper");
    expect(companionPaper.text).toContain("Acompanhante sintético");
    expect(companionPaper.text).toContain("52998224725");
    expect(companionPaper.text).not.toContain("Paciente sintético original");
    expect(companionPaper.text).not.toContain("93541134780");
    expect(companionPaper.text).not.toContain("Representante sintético privado");
    expect(companionPaper.text).not.toContain("12345678909");

    const electronic = await emit({
      target: { operation: "create" },
      editorScope: scope,
      mode: "electronic_candidate",
      identityCheck: identity,
      content: syntheticCertificateContent({
        certificateType: "attendance",
        body: "",
        startDate: null,
        durationDays: null,
        purpose: {
          kind: "attendance",
          attendanceDate: "2026-12-08",
          startTime: null,
          endTime: null,
        },
        outsideEncounterReason: reason,
      }),
    });
    expect(
      await output("medicalCertificate", electronic.entity.id, electronic.sourceHead),
    ).toMatchObject({
      status: "electronic_candidate",
      signingEligible: true,
      title: "Declaração de comparecimento",
    });

    async function prepareRx(name: string, mode: DocumentMode) {
      return prepareSyntheticDocument(api.send, {
        target: { operation: "create" },
        editorScope: scope,
        mode,
        ...(mode === "clinical_record" ? {} : { identityCheck: identity }),
        content: syntheticPrescriptionContent({
          medications: [
            {
              medicationName: name,
              dosage: "Dose sintética",
              route: "oral",
              frequency: "Frequência sintética",
              duration: "Período sintético",
              quantity: "Quantidade sintética",
            },
          ],
          outsideEncounterReason: reason,
        }),
      });
    }
    // A common classified medicine can be issued for ordinary paper. Restrictive and
    // unknown rows are allowed only as internal records, with no patient-facing bytes.
    const ordinaryReview = requireReviewableDocument(await prepareRx("Paracetamol", "paper"));
    const warnings = syntheticReviewWarnings(ordinaryReview);
    const ordinary = await confirmSyntheticDocument(api.send, ordinaryReview, {
      requestId: crypto.randomUUID(),
      ...(warnings.length
        ? {
            warningOverride: {
              acknowledged: true,
              reviewedWarnings: warnings,
              reason: "Revisão sintética registrada",
            },
          }
        : {}),
    });
    expect(await output("prescription", ordinary.entity.id, ordinary.sourceHead)).toMatchObject({
      status: "paper",
    });
    for (const medication of ["Amoxicilina", "Substância sintética não identificada"]) {
      expect((await prepareRx(medication, "paper")).status).toBe("blocked");
      const internalReview = requireReviewableDocument(
        await prepareRx(medication, "clinical_record"),
      );
      const alerts = syntheticReviewWarnings(internalReview);
      const internal = await confirmSyntheticDocument(api.send, internalReview, {
        requestId: crypto.randomUUID(),
        ...(alerts.length
          ? {
              warningOverride: {
                acknowledged: true,
                reviewedWarnings: alerts,
                reason: "Registro interno sintético",
              },
            }
          : {}),
      });
      const blocked = await output("prescription", internal.entity.id, internal.sourceHead);
      expect(blocked.status).toBe("blocked");
      expect(blocked).not.toHaveProperty("text");
    }
    // A later profile change never substitutes the issuer in reprinting the same paper.
    const changed = await api.send("/api/auth/profile", "PATCH", {
      name: "Novo nome profissional sintético",
    });
    expect(changed.status).toBe(200);
    expect(await output("examRequest", exam.entity.id, exam.sourceHead)).toEqual(paper);
    expect(await output("medicalCertificate", companion.entity.id, companion.sourceHead)).toEqual(
      companionPaper,
    );
    expect(
      await output("medicalCertificate", electronic.entity.id, electronic.sourceHead),
    ).toMatchObject({ status: "electronic_candidate", signingEligible: false });
    const stale = await output("examRequest", exam.entity.id, "Z".repeat(43));
    expect(stale.status).toBe("blocked");
    expect(stale).not.toHaveProperty("text");
    expect(
      (
        await api.send(
          "/api/document-output",
          "POST",
          {
            kind: "examRequest",
            sourceId: exam.entity.id,
            patientId: patient.id,
            expectedSourceHead: exam.sourceHead,
          },
          "",
        )
      ).status,
    ).toBe(401);
  } finally {
    await api.close();
  }
}, 30000);

test("new allergy after approval prevents paper output and new signing, but the exact signed original is retained", async () => {
  const certificate = Buffer.from(fixture.leaf, "base64");
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const x509 = new X509Certificate(certificate);
  const fingerprint = createHash("sha256").update(certificate).digest("hex");
  const trust = {
    roots: [Buffer.from(fixture.root, "base64")],
    intermediates: [],
    crls: [Buffer.from(fixture.fresh, "base64")],
  };
  let signatures = 0;
  const api = await createNativeHttpFixture(undefined, undefined, {
    crm: "CRM-SP 12345",
    configuration: () => null,
    localSigningAdapter: {
      available: () => true,
      list: async () => [
        { fingerprint, subject: "Synthetic", expiresAt: x509.validTo, certificate },
      ],
      trust: async () => trust,
      sign: async (_id, attributes) => {
        signatures++;
        return sign("sha256", attributes, key);
      },
    },
  });
  try {
    const patientResponse = await api.send("/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético para emissão",
        documentId: "93541134780",
        dateOfBirth: "1980-01-01",
        sexGender: "not_disclosed",
        address: "Endereço sintético",
      },
    });
    expect(patientResponse.status).toBe(201);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await patientResponse.json(),
    );
    await configureSyntheticProfessional(api.send);
    const approve = async (mode: "paper" | "electronic_candidate") => {
      const review = requireReviewableDocument(
        await prepareSyntheticDocument(api.send, {
          target: { operation: "create" },
          editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
          mode,
          identityCheck: await attestSyntheticPatient(api.send, patient.id),
          content: syntheticPrescriptionContent({
            outsideEncounterReason: "Emissão sintética fora do atendimento",
            medications: [
              {
                medicationName: "Paracetamol",
                dosage: "Dose sintética",
                route: "oral",
                frequency: "Frequência sintética",
                duration: "Período sintético",
                quantity: "Quantidade sintética",
              },
            ],
          }),
        }),
      );
      const warnings = syntheticReviewWarnings(review);
      const result = await confirmSyntheticDocument(api.send, review, {
        requestId: crypto.randomUUID(),
        ...(warnings.length
          ? {
              warningOverride: {
                acknowledged: true,
                reviewedWarnings: warnings,
                reason: "Revisão sintética conferida",
              },
            }
          : {}),
      });
      if (result.kind !== "prescription") throw Error("Expected prescription");
      return result;
    };
    const prepare = async (record: Awaited<ReturnType<typeof approve>>) =>
      api.send("/api/vidaas/prepare", "POST", {
        provider: "windows",
        cpf: "12345678909",
        kind: "prescription",
        patientId: patient.id,
        sourceId: record.entity.id,
        expectedSourceHead: record.sourceHead,
        expectedUpdatedAt: record.entity.updatedAt,
        confirmIdentityBinding: true,
      });
    const first = await approve("electronic_candidate");
    const originalAttempt = await prepareSigningAttempt(api.send, await prepare(first));
    const archive = await api.send(originalAttempt.path + "/finish-local", "POST", {
      provider: "windows",
      fingerprint,
      ...originalAttempt.reviewed,
    });
    expect(archive.status, await archive.clone().text()).toBe(201);
    const metadata = await archive.json();
    const filePath =
      "/api/patient-documents/" + metadata.documentId + "/file?sha256=" + metadata.sha256;
    const bytes = Buffer.from(await (await api.send(filePath)).arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(metadata.sha256);
    expect(signatures).toBe(1);
    const candidate = await approve("electronic_candidate");
    const paper = await approve("paper");
    const paperInput = {
      kind: "prescription",
      sourceId: paper.entity.id,
      patientId: patient.id,
      expectedSourceHead: paper.sourceHead,
    };
    expect(await (await api.send("/api/document-output", "POST", paperInput)).json()).toMatchObject(
      { status: "paper" },
    );
    const pendingAttempt = await prepareSigningAttempt(api.send, await prepare(candidate));
    const allergy = await api.send("/api/patient-safety", "POST", {
      patientId: patient.id,
      category: "allergy",
      label: "Paracetamol",
    });
    expect(allergy.status).toBe(201);
    const blocked = await api.send("/api/document-output", "POST", paperInput);
    expect(await blocked.json()).toMatchObject({ status: "blocked" });
    expect((await api.send(pendingAttempt.path + "/preview")).status).toBe(409);
    expect(
      (
        await api.send(pendingAttempt.path + "/finish-local", "POST", {
          provider: "windows",
          fingerprint,
          ...pendingAttempt.reviewed,
        })
      ).status,
    ).toBe(409);
    expect((await prepare(candidate)).status).toBe(409);
    expect(signatures).toBe(1);
    expect(Buffer.from(await (await api.send(filePath)).arrayBuffer())).toEqual(bytes);
    const docs = (await (await api.send("/api/patient-documents?patientId=" + patient.id)).json())
      .patientDocuments;
    expect(docs.filter((doc: { signedPdf?: unknown }) => doc.signedPdf)).toHaveLength(1);
  } finally {
    await api.close();
  }
}, 30000);
