import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { AcousticUncertainty, AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import {
  AcceptedEncounterScore,
  EncounterTranscript,
} from "@pluma/contracts/realtime/encounter-api";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { Effect, Schema } from "effect";
import { createNativeHttpFixture } from "../../apps/server/bun-test/native-http-helpers";
import { prepareTranscriptFinal } from "../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../packages/projections/src/system-audit";
import { readVaultSession } from "../../packages/server-runtime/src/auth/local-auth";
import { localEndpoint } from "../../packages/server-runtime/src/services/ai-settings";
import { refreshAudioReviewTelemetry } from "../../packages/server-runtime/src/services/audio-review-telemetry";
import { VaultLifecycleService } from "../../packages/server-runtime/src/services/vault-lifecycle";
import { prepareSyntheticAiReviewResponse } from "../../quality/fixtures/document-review";
import { runSequential } from "./client";

const pneumonia =
  "Pneumonia adquirida na comunidade, tosse com febre e escarro; tratamento ambulatorial.";
const cases = [
  {
    id: "polarity",
    text: "Eu me sinto em segura com o tratamento.",
    surface: "em segura",
    alternative: "insegura",
    review: "scribe",
  },
  {
    id: "drug_unresolved",
    text: "Uso hidralazina 25 mg.",
    surface: "hidralazina",
    alternative: "hidroxizina",
    review: "scribe",
  },
  {
    id: "drug_resolved_by_doctor",
    text: "Uso hidralazina 25 mg.",
    surface: "hidralazina",
    alternative: "hidroxizina",
    note: "Medicamento confirmado: usa hidroxizina 25 mg.",
    review: "note",
  },
  {
    id: "harmless_grammar",
    text: "Eu fica cansada ao caminhar.",
    surface: "fica",
    alternative: "fico",
    review: "none",
  },
  {
    id: "ambiguous_number",
    text: pneumonia + " Escore de gravidade CURB-65. Frequência respiratória: 32 irpm.",
    surface: "32",
    alternative: "22",
    review: "medcalc",
  },
  {
    id: "rx_catalog_cross_check",
    text: pneumonia + " Relata alergia a amoxicilina.",
    surface: "amoxicilina",
    alternative: "amitriptilina",
    review: "rx",
  },
] as const;

type Scenario = (typeof cases)[number];
type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;

function syntheticDocument(index: number) {
  const digits = String(index + 1)
    .padStart(9, "0")
    .split("")
    .map(Number);
  for (const length of [9, 10]) {
    const remainder = digits.reduce((sum, digit, i) => sum + digit * (length + 1 - i), 0) % 11;
    digits.push(remainder < 2 ? 0 : 11 - remainder);
  }
  return digits.join("");
}

async function runCase(api: Fixture, scenario: Scenario, index: number) {
  const evidence: Record<string, unknown> = {};
  const issues: string[] = [];
  const check = (condition: unknown, message: string) => {
    if (!condition) issues.push(message);
  };
  const request = async (key: string, path: string, method = "GET", payload?: unknown) => {
    const response = await api.send(path, method, payload);
    const body: unknown = await response.json();
    if (key) evidence[key] = { status: response.status, body };
    return { status: response.status, body };
  };
  const read = async <S extends Schema.Decoder<unknown>>(
    key: string,
    path: string,
    schema: S,
    payload?: unknown,
    status = 200,
  ): Promise<S["Type"]> => {
    const result = await request(key, path, payload === undefined ? "GET" : "POST", payload);
    assert.equal(result.status, status, `${path} retornou HTTP ${result.status}`);
    return Schema.decodeUnknownSync(schema)(result.body);
  };

  try {
    const patient = await api.patient(syntheticDocument(index));
    const started = await request("", "/api/consultations/start", "POST", {
      patientId: patient.id,
      aiPreference: "informed",
    });
    assert.equal(started.status, 201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(started.body);
    if ("note" in scenario) {
      const note = await request("", "/api/consultations/" + consultation.id, "PATCH", {
        expectedUpdatedAt: consultation.updatedAt,
        assessment: scenario.note,
      });
      assert.equal(note.status, 200);
    }
    const { text, surface, alternative } = scenario;
    const startChar = Array.from(text.slice(0, text.indexOf(surface))).length;
    const turn = Schema.decodeUnknownSync(EncounterTranscript)({
      factType: "transcript_final",
      turnId: crypto.randomUUID(),
      streamId: crypto.randomUUID(),
      encounterId: consultation.id,
      patientId: patient.id,
      sequence: 0,
      text,
      speaker: "unknown",
      segment: { id: "0-0", speakerId: "0", revision: 1 },
      startedAtMs: 0,
      endedAtMs: 1800,
      diarizationReconciled: false,
      recordedAt: new Date().toISOString(),
      uncertainties: [
        {
          id: scenario.id,
          kind: "substitution",
          surfaceText: surface,
          alternatives: [{ text: alternative, supportCount: 2, beamSize: 4, deltaScore: 0.05 }],
          wordConfidence: 0.67,
          triggerReasons: ["tight_beam_tie"],
          startMs: 700,
          endMs: 1120,
          startChar,
          endChar: startChar + Array.from(surface).length,
          status: "open",
        },
      ],
    });
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const session = readVaultSession(vault, new Headers({ Cookie: api.cookie }));
            assert(session);
            const { id, name, role } = session.user;
            vault.append(
              prepareTranscriptFinal({ id, name, role }, turn, turn.turnId),
              nativeVaultReducer,
            );
            refreshAudioReviewTelemetry(vault, patient.id, consultation.id);
          }),
        ),
      ),
    );

    const base = "/api/encounters/" + consultation.id;
    let scoreProposalId: string | undefined;
    if (scenario.review === "medcalc") {
      const scores = await read(
        "scores",
        base + "/scores/propose",
        Schema.Array(ScoreProposalCard),
        { calculatorId: "curb-65" },
      );
      const curb = scores.find(({ calculatorId }) => calculatorId === "curb-65");
      check(curb?.kind === "partial", "CURB-65 deve permanecer parcial até revisão.");
      if (curb) {
        scoreProposalId = curb.proposalId;
        const field = curb.fields.respiratoryRate;
        check(
          field?.state === "Missing" || (field?.state === "Confirmed" && field.value === 32),
          "Uma alternativa acústica não pode ser escolhida como fato.",
        );
        check(
          field?.pendingReview?.some(({ uncertaintyId }) => uncertaintyId === scenario.id),
          "A frequência respiratória deve exigir revisão.",
        );
        check(
          curb.pendingReview?.some(
            ({ uncertaintyId, targetPath }) =>
              uncertaintyId === scenario.id && targetPath === "fields.respiratoryRate",
          ),
          "A proposta deve apontar para a frequência respiratória.",
        );
        const approval = await request("scoreApproval", base + "/scores/approve", "POST", {
          proposalId: curb.proposalId,
        });
        check(
          approval.status === 409 && /pontos de áudio/iu.test(JSON.stringify(approval.body)),
          "A aprovação de escore pendente deve exigir revisão de áudio.",
        );
      }
    }
    if (scenario.review === "medcalc" || scenario.review === "rx") {
      const protocols = await read(
        "rx",
        base + "/rx/propose",
        Schema.Array(PrescriptionProposal),
        {},
      );
      const proposal = protocols.find(({ protocolId }) => protocolId === "pneumonia-comunitaria");
      check(
        proposal?.engineStamp.engine === "rx-protocols" && proposal?.approvalRequired,
        "O seletor deve encaminhar pneumonia ao motor de prescrição.",
      );
      if (proposal && scenario.review === "medcalc") {
        check(
          !proposal.pendingReview?.length,
          "A dúvida de escore não deve bloquear esta prescrição.",
        );
      }
      if (proposal && scenario.review === "rx") {
        check(
          proposal.pendingReview?.some(
            ({ uncertaintyId, targetDomain }) =>
              uncertaintyId === scenario.id && targetDomain === "prescription",
          ),
          "A alergia ambígua deve exigir revisão neste protocolo.",
        );
        check(
          proposal.blocked &&
            proposal.alerts.some(
              ({ code, severity }) => code === "renal_data_missing" && severity === "blocking",
            ),
          "O bloqueio renal determinístico deve ser preservado.",
        );
        const prescriptionFacts = async () =>
          (await api.clinicalFacts())
            .filter(({ content }) =>
              [
                "PrescriptionCreated.v1",
                "PrescriptionUpdated.v1",
                "PrescriptionReviewed.v1",
              ].includes(content.type),
            )
            .map(({ header }) => header.factId)
            .toSorted();
        const before = await prescriptionFacts();
        const approval = await prepareSyntheticAiReviewResponse(
          api.send,
          patient.id,
          consultation.id,
          { proposalId: proposal.proposalId, quantities: ["1 embalagem"] },
        );
        const body: unknown = await approval.json();
        evidence.rxApproval = { status: approval.status, body };
        check(
          approval.status === 409 &&
            typeof body === "object" &&
            body !== null &&
            "code" in body &&
            body.code === "PrescriptionSafetyBlockedError",
          "A recusa determinística de prescrição deve ter precedência.",
        );
        check(
          JSON.stringify(await prescriptionFacts()) === JSON.stringify(before),
          "A revisão bloqueada não pode criar nem alterar fatos de prescrição.",
        );
      }
    } else {
      const targetSection = scenario.id.startsWith("drug")
        ? "Medicamentos em uso"
        : "História da doença atual";
      const sections = [targetSection];
      const propose = (key: string) =>
        read(key, base + "/scribe/propose", ScribeDraftProposal, { templateSections: sections });
      const draft = await propose("scribe");
      const content = draft.sections[targetSection] ?? "";
      const grounded =
        content.length > 0 &&
        !/[{}[\]]$/u.test(content.trim()) &&
        content.trim().toLowerCase() !== text.trim().toLowerCase() &&
        !Object.hasOwn(draft.sections, "transcricao") &&
        (scenario.id.startsWith("drug")
          ? /hidralazina|hidroxizina/iu.test(content) && /25\s*mg/iu.test(content)
          : scenario.id === "polarity"
            ? /segur/iu.test(content) && /tratamento/iu.test(content)
            : /cansa|fadig|fatig/iu.test(content) && /caminh|andar/iu.test(content));
      check(
        grounded,
        "O Scribe deve redigir a informação clínica sustentada na seção " + targetSection + ".",
      );
      check(
        draft.evidence.some(({ sourceId }) => sourceId === turn.turnId),
        "A anamnese deve referenciar a transcrição.",
      );
      if (scenario.review === "scribe") {
        check(
          draft.pendingReview?.some(
            ({ uncertaintyId, targetDomain, targetPath }) =>
              uncertaintyId === scenario.id &&
              targetDomain === "anamnesis" &&
              targetPath === targetSection,
          ),
          "A anamnese deve indicar a seção que depende de revisão.",
        );
      } else {
        check(!draft.pendingReview?.length, "A anamnese não deve exigir revisão neste caso.");
      }
      if ("note" in scenario) {
        check(
          draft.sections["avaliação"] === scenario.note &&
            /hidroxizina/iu.test(content) &&
            draft.evidence.some(
              (ref) => ref.sourceKind === "manual_note" && ref.excerpt?.includes("hidroxizina"),
            ) &&
            draft.resolvedByDoctorNoteIds?.includes(scenario.id) &&
            !/hidralazina/iu.test(Object.values(draft.sections).join(" ")),
          "A nota deve resolver a dúvida e prevalecer em todas as seções.",
        );
      }
    }
    const turns = await read(
      "transcripts",
      base + "/transcripts",
      Schema.Array(EncounterTranscript),
    );
    const point = turns[0]?.uncertainties?.find(({ id }) => id === scenario.id);
    const telemetry = await read(
      "telemetry",
      base + "/audio-review/telemetry",
      AudioReviewTelemetry,
    );
    const promoted = scenario.review !== "note" && scenario.review !== "none";
    check(
      telemetry.funnel1Count === 1 &&
        telemetry.funnel2PromotedCount === Number(promoted) &&
        telemetry.resolvedByNoteCount === Number(scenario.review === "note") &&
        point?.status === (scenario.review === "note" ? "resolved_by_note" : "open") &&
        Boolean(point?.promoted) === promoted,
      "O estado persistido e a telemetria da revisão devem corresponder ao cenário.",
    );
    if (scenario.review === "medcalc" && scoreProposalId) {
      const replaced = await request(
        "scoreReading",
        base + "/uncertainties/" + scenario.id,
        "PATCH",
        { status: "replaced_with_alternative", chosenText: alternative, reviewTimeMs: 0 },
      );
      assert.equal(replaced.status, 200);
      const reviewed = await read(
        "scoreRecalculation",
        base + "/scores/review",
        ScoreProposalCard,
        {
          proposalId: scoreProposalId,
        },
      );
      const field = reviewed.fields.respiratoryRate;
      check(
        field?.state === "Confirmed" && field.value === 22 && !reviewed.pendingReview?.length,
        "O recálculo precisa usar FR 22 e retirar a pendência.",
      );
      const values = {
        mode: "curb-65",
        ageYears: 72,
        systolicBloodPressure: 110,
        diastolicBloodPressure: 70,
        confusion: false,
        urea: { value: 5, unit: "mmol-l" },
      };
      const fields = Object.fromEntries(
        Object.entries(values)
          .filter(([key]) => reviewed.kind === "partial" && reviewed.missingFields.includes(key))
          .map(([key, value]) => {
            const clinicianEvidence = {
              sourceKind: "clinician_input",
              sourceId: reviewed.proposalId,
            };
            return [
              key,
              value === false
                ? { state: "ExplicitlyDenied", evidence: clinicianEvidence }
                : { state: "Confirmed", value, evidence: clinicianEvidence },
            ];
          }),
      );
      const accepted = await read(
        "scoreAcceptedAfterReview",
        base + "/scores/approve",
        AcceptedEncounterScore,
        {
          proposalId: reviewed.proposalId,
          ...(reviewed.kind === "partial" && { fields }),
        },
        201,
      );
      check(
        accepted.numericScore === 1 && accepted.engineStamp.engine === "medcalc-lean",
        "O motor Lean deve calcular CURB-65 igual a 1 após a troca.",
      );
    }
    if (scenario.review === "scribe" && point?.promoted) {
      const replaced = await request(
        "clinicianReview",
        base + "/uncertainties/" + scenario.id,
        "PATCH",
        {
          status: "replaced_with_alternative",
          chosenText: alternative,
          reviewTimeMs: 1100,
        },
      );
      assert.equal(replaced.status, 200);
      check(
        Schema.decodeUnknownSync(AcousticUncertainty)(replaced.body).chosenText === alternative,
        "A correção do profissional deve ser registrada.",
      );
      const draft = await read(
        "afterClinicianReview",
        base + "/scribe/propose",
        ScribeDraftProposal,
        {
          templateSections: [
            scenario.id === "polarity" ? "História da doença atual" : "Medicamentos em uso",
          ],
        },
      );
      check(
        !draft.pendingReview?.length &&
          !Object.hasOwn(draft.sections, "transcricao") &&
          (
            draft.sections[
              scenario.id === "polarity" ? "História da doença atual" : "Medicamentos em uso"
            ] ?? ""
          )
            .toLowerCase()
            .includes(alternative),
        "O rascunho regenerado deve refletir a leitura revisada.",
      );
    }
  } catch (error) {
    issues.push(error instanceof Error ? error.message : String(error));
  }
  return { case: scenario.id, issues, ...evidence };
}

const { values } = parseArgs({
  options: {
    "ai-url": { type: "string" },
    "ai-model": { type: "string" },
    report: { type: "string" },
    help: { type: "boolean" },
  },
});
const usage =
  "bun tooling/ai-e2e/acoustic-review.ts --ai-url http://127.0.0.1:18879/v1 --ai-model MODELO [--report ARQUIVO]";
if (values.help) {
  console.log(usage);
} else {
  assert(values["ai-url"] && values["ai-model"]?.trim(), usage);
  const endpoint = localEndpoint(values["ai-url"]);
  const model = values["ai-model"];
  const provider = { kind: "local", baseUrl: endpoint.href.replace(/\/+$/u, ""), model };
  const directory = mkdtempSync(join(tmpdir(), "pluma-acoustic-review-"));
  let rows: Awaited<ReturnType<typeof runCase>>[];
  try {
    const api = await createNativeHttpFixture({
      localAi: { localAiDirectory: directory },
      audio: { nemotronDirectory: directory },
    });
    try {
      const settings = await api.send("/api/settings/ai", "PUT", {
        scribe: provider,
        score_extractor: provider,
        rx_selector: provider,
      });
      assert.equal(settings.status, 200, await settings.text());
      rows = await runSequential(cases, (scenario, index) => {
        console.error(scenario.id);
        return runCase(api, scenario, index);
      });
    } finally {
      await api.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const failures = rows.filter(({ issues }) => issues.length > 0).length;
  const report = { type: "acoustic-review", endpoint: provider.baseUrl, model, failures, rows };
  if (values.report) await Bun.write(values.report, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
  if (failures) process.exitCode = 1;
}
