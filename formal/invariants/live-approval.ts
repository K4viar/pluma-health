import {
  readActiveSyntheticEditorScope,
  requireReviewableDocument,
  syntheticReviewWarnings,
} from "../../quality/fixtures/document-review";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type ConfirmDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { LabExtractionProposal } from "@pluma/contracts/ai/ocr";
import { createOcrSidecarFixture, ocrTestUpload } from "../../apps/server/bun-test/fixtures/ocr";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { parseClinicalEntity } from "../../packages/clinical-facts/src/record";
import { clinicalSummaryOutputSchema } from "@pluma/contracts/clinical-summary";
import {
  consultationOutputSchema,
  encounterDraftOutputSchema,
  type Consultation,
} from "@pluma/contracts/consultation";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { NativeUserSessionSchema } from "@pluma/contracts/native-auth";
import {
  AcceptedEncounterScore,
  VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import { Schema } from "effect";
import { isDeepStrictEqual } from "node:util";
import {
  createNativeHttpFixture,
  openSyntheticNote,
} from "../../apps/server/bun-test/native-http-helpers";
import type { InvariantCheck } from "./check";

type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;

const scoreFields = [
  { field: "cutDown", excerpt: "Pensou em reduzir o consumo de álcool." },
  { field: "annoyed", excerpt: "Sentiu irritação com críticas ao consumo." },
  { field: "guilty", excerpt: "Sentiu culpa por beber." },
  { field: "eyeOpener", excerpt: "Bebeu pela manhã para se sentir melhor." },
].map(({ field, excerpt }) => ({
  field,
  excerpt,
  state: "Confirmed",
  value: true,
  sourceIndex: 0,
}));
const originalNote = ["Avaliação CAGE e asma.", ...scoreFields.map(({ excerpt }) => excerpt)].join(
  " ",
);
const scribeText = "Histórico exclusivamente sintético para revisão.";
const session = Schema.Struct({ user: NativeUserSessionSchema });
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function read<A>(schema: Schema.Decoder<A>, response: Response, status = 200) {
  const body: unknown = await response.json();
  if (response.status !== status)
    throw new Error(`${response.url} returned ${response.status}: ${JSON.stringify(body)}`);
  return Schema.decodeUnknownSync(schema)(body);
}

async function signIn(api: Fixture, role: "clinician" | "viewer") {
  const credentials = {
    email: `${role}@inv-01.example.invalid`,
    password: "SYNTHETIC_INV_01_PASSWORD",
  };
  const created = await api.send("/api/users", "POST", { ...credentials, role, name: role });
  if (created.status !== 201) throw new Error(`Could not create ${role}: ${await created.text()}`);
  const login = await api.send("/api/auth/sign-in/password", "POST", credentials, "");
  if (!login.ok) throw new Error(`Could not sign in ${role}: ${await login.text()}`);
  return login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

function rxCommand({ proposalId }: typeof PrescriptionProposal.Type) {
  return {
    proposalId,
    selectedMedications: ["sulfato de salbutamol"],
    quantities: ["1 embalagem"],
  };
}

const labCommand = (proposal: typeof LabExtractionProposal.Type) => ({
  approved: true,
  expectedRevision: proposal.revision,
  rows: proposal.rows.map(({ id, value, unit, collectionDate }) => ({
    id,
    value,
    unit,
    collectionDate,
  })),
});

export const approvalScoreReplies = [{ fields: scoreFields }];

export async function verifyLiveApproval(
  check: InvariantCheck,
  options: Parameters<typeof createNativeHttpFixture>[0],
) {
  const ocr = createOcrSidecarFixture();
  const api = await createNativeHttpFixture({ ...options, localAi: ocr.localAi });
  let sharedDraft: Awaited<ReturnType<typeof openSyntheticNote>> | undefined;
  try {
    const clinician = await signIn(api, "clinician");
    const viewer = await signIn(api, "viewer");
    const { user: author } = await read(
      session,
      await api.send("/api/session", "GET", undefined, clinician),
    );
    const { user: editor } = await read(session, await api.send("/api/session"));
    const patient = await api.patient();
    const { consultation } = await read(
      consultationOutputSchema,
      await api.send(
        "/api/consultations/start",
        "POST",
        { patientId: patient.id, aiPreference: "informed" },
        clinician,
      ),
      201,
    );
    check.require(
      consultation.aiPreference === "informed" &&
        consultation.aiPreferenceRecordedByUserId === author.id &&
        consultation.aiPreferenceRecordedAt === consultation.updatedAt,
      { preference: consultation.aiPreference },
      "Synthetic clinician did not record the encounter AI choice",
    );
    const note = `/api/consultations/${consultation.id}`;
    const encounter = `/api/encounters/${consultation.id}`;
    const summary = `/api/patients/${patient.id}/clinical-summary`;
    const { clinicalSummary } = await read(clinicalSummaryOutputSchema, await api.send(summary));
    await read(
      clinicalSummaryOutputSchema,
      await api.send(summary, "PATCH", {
        expectedUpdatedAt: clinicalSummary.updatedAt,
        relevantHistory: scribeText,
      }),
    );
    const { consultation: initial } = await read(
      consultationOutputSchema,
      await api.send(
        note,
        "PATCH",
        {
          expectedUpdatedAt: consultation.updatedAt,
          reasonForEncounter: originalNote,
        },
        clinician,
      ),
    );

    const step = async (
      action: string,
      request: () => Promise<Response>,
      expectedStatus: number,
      ...writes: { type: string; actorId: string }[]
    ) => {
      const before = await api.clinicalFacts();
      const response = await request();
      const after = await api.clinicalFacts();
      const appended = after
        .slice(before.length)
        .map(({ content: { type, actorId, payload } }) => ({
          type,
          actorId,
          payload,
        }));
      const example = { action, expectedStatus, status: response.status, appended };
      check.count("live transitions");
      check.require(
        isDeepStrictEqual(after.slice(0, before.length), before),
        example,
        "Prior clinical facts changed",
      );
      check.require(
        isDeepStrictEqual(
          appended.map(({ type, actorId }) => ({ type, actorId })),
          writes,
        ),
        example,
        writes.length
          ? "Expected the reviewed clinical facts from the approving clinician"
          : "Chart changed without valid explicit approval",
      );
      check.require(
        response.status === expectedStatus,
        example,
        "Unexpected HTTP approval outcome",
      );
      return response;
    };
    const post = (path: string, body: unknown, cookie = clinician) =>
      api.send(encounter + path, "POST", body, cookie);
    const previewRx = async (proposal: typeof PrescriptionProposal.Type, cookie = clinician) => {
      const actorSend = (path: string, method = "GET", body?: unknown) =>
        api.send(path, method, body, cookie);
      const editorScope = await readActiveSyntheticEditorScope(
        actorSend,
        patient.id,
        consultation.id,
        "prescription",
      );
      // Read the reviewed editor scope before measuring the approval transition.
      return () =>
        post(
          "/rx/preview",
          {
            ...rxCommand(proposal),
            editorScope,
            mode: "clinical_record",
          },
          cookie,
        );
    };

    const scribe = async (label: string) => {
      const proposal = await read(
        ScribeDraftProposal,
        await step(label, () => post("/scribe/propose", {}), 200, {
          type: "ScribeGenerated.v1",
          actorId: author.id,
        }),
      );
      const audit = (await api.clinicalFacts()).at(-1)?.content;
      const { entity: rawEntity } = Schema.decodeUnknownSync(
        Schema.Struct({ kind: Schema.Literal("scribeGeneration"), entity: Schema.Unknown }),
      )(audit?.payload);
      const entity = parseClinicalEntity("scribeGeneration", rawEntity);
      check.require(
        entity.id === proposal.proposalId &&
          entity.patientId === patient.id &&
          entity.consultationId === consultation.id &&
          entity.actorId === author.id &&
          entity.claimCount === (proposal.grounding?.claims.length ?? 0) &&
          entity.claimOrigins.length === entity.claimCount &&
          new Set(entity.claimOrigins).size === entity.claimCount &&
          entity.claimOrigins.every((origin) => /^[0-9a-f]{64}$/u.test(origin)) &&
          !JSON.stringify(audit?.payload).includes(scribeText) &&
          !JSON.stringify(audit?.payload).includes(originalNote),
        { proposalId: proposal.proposalId, audit },
        "Generation audit did not bind the exact proposal or retained clinical wording",
      );
      return proposal;
    };
    const score = async (label: string) => {
      const [card] = await read(
        Schema.Array(ScoreProposalCard),
        await step(label, () => post("/scores/propose", { calculatorId: "cage" }), 200),
      );
      if (card?.kind !== "computable") throw new Error("Expected a computable CAGE proposal");
      return card;
    };
    const prescription = async (label: string) => {
      const [proposal] = await read(
        Schema.Array(PrescriptionProposal),
        await step(label, () => post("/rx/propose", {}), 200),
      );
      if (!proposal) throw new Error("Expected an Rx proposal");
      return proposal;
    };
    const applyScribe = (
      draft: typeof ScribeDraftProposal.Type,
      reviewed: Consultation,
      cookie = clinician,
    ) => {
      const text = draft.sections.antecedentes;
      if (text !== scribeText) throw new Error("Expected a synthetic Scribe section");
      return api.send(
        note,
        "PATCH",
        {
          expectedUpdatedAt: reviewed.updatedAt,
          richTextContentJson: {
            type: "doc",
            content: [...(reviewed.richTextContentJson.content ?? []), paragraph(text)],
          },
        },
        cookie,
      );
    };

    const labs = `/api/patients/${patient.id}/labs`;
    const labUpload = { ...ocrTestUpload(), consultationId: consultation.id };
    const extractLab = (action: string) =>
      step(
        action,
        () => api.send(labs + "/extract-from-file", "POST", labUpload, clinician),
        200,
      ).then((response) => read(LabExtractionProposal, response));
    const labTarget = (proposal: typeof LabExtractionProposal.Type) =>
      labs + "/proposals/" + proposal.proposalId;
    const approveLab = (
      proposal: typeof LabExtractionProposal.Type,
      body: unknown,
      cookie = clinician,
    ) => api.send(labTarget(proposal) + "/approve", "POST", body, cookie);

    const discardedLab = await extractLab("extract lab without chart writes");
    await step(
      "discard lab proposal without chart writes",
      () => api.send(labTarget(discardedLab), "DELETE", undefined, clinician),
      200,
    );
    await step(
      "refuse approval for discarded lab",
      () => approveLab(discardedLab, labCommand(discardedLab)),
      404,
    );
    const oldLab = await extractLab("extract lab before concurrent encounter edit");
    await step(
      "refuse lab without explicit approval",
      () => approveLab(oldLab, { ...labCommand(oldLab), approved: false }),
      400,
    );
    await step(
      "refuse lab approval by viewer",
      () => approveLab(oldLab, labCommand(oldLab), viewer),
      403,
    );
    await step(
      "refuse lab approval by another session",
      () => approveLab(oldLab, labCommand(oldLab), api.cookie),
      404,
    );

    const oldScribe = await scribe("emit Scribe");
    const oldScore = await score("emit score");
    const oldRx = await prescription("emit Rx");
    if (oldRx.blocked) throw new Error("Expected an eligible Rx proposal");
    const manualNote = `${originalNote} Edição manual concorrente.`;
    const manualEvolution = "Evolução manual salva por outra sessão.";
    const edit = await step(
      "edit note from a second session",
      () =>
        api.send(note, "PATCH", {
          expectedUpdatedAt: initial.updatedAt,
          reasonForEncounter: manualNote,
          richTextContentJson: { type: "doc", content: [paragraph(manualEvolution)] },
        }),
      200,
      { type: "ConsultationUpdated.v1", actorId: editor.id },
    );
    const { consultation: current } = await read(consultationOutputSchema, edit);
    check.require(
      current.updatedAt !== initial.updatedAt,
      { initial, current },
      "Manual edit did not advance the revision",
    );

    await step(
      "refuse lab approval for outdated chart",
      () => approveLab(oldLab, labCommand(oldLab)),
      409,
    );
    const freshLab = await extractLab("extract fresh lab without chart writes");
    const approvedLab = await step(
      "explicit lab approval",
      () => approveLab(freshLab, labCommand(freshLab)),
      201,
      { type: "PatientDocumentArchived.v1", actorId: author.id },
      { type: "LabResultRecorded.v1", actorId: author.id },
    );
    const [lab] = await read(Schema.Array(VersionedEncounterLabResult), approvedLab, 201);
    check.require(
      lab?.patientId === patient.id &&
        lab.consultationId === consultation.id &&
        lab.ocrSource?.proposalId === freshLab.proposalId &&
        lab.ocrSource.reviewedRevision === freshLab.revision,
      lab,
      "Lab fact did not bind the patient, encounter and reviewed proposal",
    );
    await step("retry lab approval", () => approveLab(freshLab, labCommand(freshLab)), 201);

    await step("refuse stale Scribe insertion", () => applyScribe(oldScribe, initial), 409);
    await step(
      "refuse stale score",
      () => post("/scores/approve", { proposalId: oldScore.proposalId }),
      409,
    );
    await step("refuse stale Rx", await previewRx(oldRx), 409);

    const draftRx = await prescription("emit Rx before saving a private draft");
    const declined = await scribe("emit Scribe for private review");
    const declinedSection = declined.sections.antecedentes;
    if (declinedSection !== scribeText) throw new Error("Expected the review section");
    const { title, consultationDate, reasonForEncounter, assessment, plan } = current;
    const privateDraft = await read(
      encounterDraftOutputSchema,
      await step(
        "save new private draft",
        () =>
          api.send(
            note + "/draft",
            "PATCH",
            {
              expectedRevision: null,
              title,
              consultationDate,
              reasonForEncounter,
              assessment,
              plan,
              richTextContentJson: {
                type: "doc",
                content: [paragraph(manualEvolution), paragraph(declinedSection)],
              },
            },
            clinician,
          ),
        200,
        { type: "EncounterDraftSaved.v1", actorId: author.id },
      ),
    );
    await step("refuse Rx after draft edit", await previewRx(draftRx), 409);
    await step(
      "reviewer discards private draft",
      () =>
        api.send(
          note + "/draft",
          "DELETE",
          { expectedRevision: privateDraft.draft?.revision },
          clinician,
        ),
      200,
      { type: "EncounterDraftDiscarded.v1", actorId: author.id },
    );
    const discarded = await read(
      encounterDraftOutputSchema,
      await api.send(note + "/draft", "GET", undefined, clinician),
    );
    const afterDiscard = await read(consultationOutputSchema, await api.send(note));
    check.require(
      discarded.draft === null && isDeepStrictEqual(afterDiscard.consultation, current),
      discarded,
      "Discard changed the committed chart or retained the private draft",
    );

    sharedDraft = await openSyntheticNote(api.runtime, author, consultation.id);
    const freshScribe = await scribe("emit Scribe at current revision");
    const freshScore = await score("emit score at current revision");
    const freshRx = await prescription("emit Rx at current revision");
    await step(
      "refuse Scribe insertion by reader",
      () => post("/yjs/snapshot", { expectedUpdatedAt: current.updatedAt }, viewer),
      403,
    );
    const scoreCommand = { proposalId: freshScore.proposalId };
    await step(
      "refuse score approval by another professional",
      () => post("/scores/approve", scoreCommand, api.cookie),
      404,
    );
    await step(
      "refuse Rx approval by another professional",
      await previewRx(freshRx, api.cookie),
      404,
    );

    const accepted = await read(
      AcceptedEncounterScore,
      await step("explicit score approval", () => post("/scores/approve", scoreCommand), 201, {
        type: "AcceptedScoreFact.v1",
        actorId: author.id,
      }),
      201,
    );
    check.require(
      accepted.proposalId === freshScore.proposalId && accepted.acceptedByClinicianId === author.id,
      accepted,
      "Score fact did not bind the proposal and clinician",
    );
    await step("retry score approval", () => post("/scores/approve", scoreCommand), 201);
    const canonical = requireReviewableDocument(
      await read(
        documentReviewResultSchema,
        await step("review Rx without publishing facts", await previewRx(freshRx), 200),
      ),
    );
    const warnings = syntheticReviewWarnings(canonical);
    const approve: ConfirmDocumentReview = {
      kind: "prescription",
      reviewId: canonical.reviewId,
      requestId: crypto.randomUUID(),
      approved: true,
      ...(warnings.length && {
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: warnings,
          reason: "Revisão sintética dos alertas",
        },
      }),
    };
    const approved = await read(
      confirmDocumentReviewResultSchema,
      await step(
        "explicit Rx approval",
        () => api.send("/api/document-reviews/confirm", "POST", approve, clinician),
        201,
        {
          type: "PrescriptionCreated.v1",
          actorId: author.id,
        },
      ),
      201,
    );
    if (approved.kind !== "prescription") throw new Error("Expected reviewed prescription.");
    const issued = approved.entity;
    check.require(
      issued.createdByUserId === author.id &&
        issued.consultationId === consultation.id &&
        issued.medications.length === 1 &&
        issued.medications[0]?.medicationName === rxCommand(freshRx).selectedMedications[0],
      issued,
      "Prescription did not match the reviewed proposal and clinician",
    );
    await step(
      "retry Rx approval",
      () => api.send("/api/document-reviews/confirm", "POST", approve, clinician),
      201,
    );

    const beforeSharedEdit = await prescription("emit Rx before collaborative edit");
    const reviewed = freshScribe.sections.antecedentes;
    if (reviewed !== scribeText) throw new Error("Expected the reviewed Scribe section");
    await sharedDraft.append(reviewed);
    await step(
      "refuse Rx after collaborative edit and before snapshot commit",
      await previewRx(beforeSharedEdit),
      409,
    );
    const snapshot = (revision: string) => post("/yjs/snapshot", { expectedUpdatedAt: revision });
    await step("refuse stale Scribe snapshot", () => snapshot(initial.updatedAt), 409);
    const committed = await read(
      YjsSnapshotCommit,
      await step("explicit Scribe snapshot", () => snapshot(current.updatedAt), 201, {
        type: "ConsultationUpdated.v1",
        actorId: author.id,
      }),
      201,
    );
    const { consultation: persisted } = await read(consultationOutputSchema, await api.send(note));
    check.require(
      persisted.yjsSnapshotBlobId === committed.snapshotBlobId &&
        committed.committedByClinicianId === author.id &&
        persisted.reasonForEncounter === manualNote &&
        persisted.renderedHtml === `<p>${scribeText}</p><p>${manualEvolution}</p>`,
      persisted,
      "Scribe insertion did not preserve the manual edit",
    );

    const safety = await api.send("/api/patient-safety", "POST", {
      patientId: patient.id,
      category: "allergy",
      label: "salbutamol",
    });
    if (safety.status !== 201)
      throw new Error(`Could not create synthetic allergy: ${await safety.text()}`);
    const blocked = await prescription("emit blocked Rx");
    const refused = await step("reject blocked Rx issuance", await previewRx(blocked), 409);
    const rejection = Schema.decodeUnknownSync(Schema.Struct({ code: Schema.String }))(
      await refused.json(),
    );
    check.require(
      blocked.blocked && rejection.code === "PrescriptionSafetyBlockedError",
      { blocked, rejection },
      "Blocked proposal did not reach the prescription safety gate",
    );
  } finally {
    try {
      await sharedDraft?.close();
    } finally {
      try {
        await api.close();
      } finally {
        ocr.close();
      }
    }
  }
}
