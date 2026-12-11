import { PrescriptionProposal, ProtocolId, type SafetyAlert } from "@pluma/contracts";
import type { evaluateProtocol } from "@pluma/rx-protocols";
import { Schema } from "effect";
import { isDeepStrictEqual } from "node:util";
import { type Awaitable, createdAt, InvariantCheck, proposalContext } from "./check";

type IssuanceAttempt = "direct" | "approved" | "stale";
type RxInput = { alerts: readonly SafetyAlert[]; attempt: IssuanceAttempt };
export type RxEvaluate = (
  input: RxInput,
  issue: () => void,
) => Awaitable<{ proposal: PrescriptionProposal; canEmitDirectly: boolean }>;

export type LiveRxEvaluate = (
  input: Parameters<typeof evaluateProtocol>[0],
) => Awaitable<PrescriptionProposal>;

const alertPool: readonly SafetyAlert[] = [
  { code: "info-a", severity: "info", message: "Informativo" },
  { code: "warning-a", severity: "warning", message: "Atenção" },
  { code: "blocking-a", severity: "blocking", message: "Bloqueio A" },
  { code: "blocking-b", severity: "blocking", message: "Bloqueio B" },
];

const proposalBase = {
  ...proposalContext,
  protocolId: ProtocolId.make("invariant-protocol"),
  medications: [],
  engineStamp: { engine: "rx-protocols", engineVersion: "fixture", computedAt: createdAt },
  createdAt,
} satisfies Omit<PrescriptionProposal, "alerts" | "approvalRequired" | "blocked">;

const isProposal = Schema.is(PrescriptionProposal);

export const evaluateRxModel: RxEvaluate = ({ alerts, attempt }, issue) => {
  const blocked = alerts.some(({ severity }) => severity === "blocking");
  if (!blocked && attempt === "approved") issue();
  return {
    proposal: { ...proposalBase, alerts, blocked, approvalRequired: true },
    canEmitDirectly: false,
  };
};

export async function verifyRxBlocking(rxEvaluate?: RxEvaluate, liveRxEvaluate?: LiveRxEvaluate) {
  const check = new InvariantCheck("INV-05");
  for (let mask = 0; mask < 2 ** alertPool.length; mask++) {
    const alerts = alertPool.filter((_, index) => (mask & (1 << index)) !== 0);
    const requiredBlock = alerts.some((alert) => alert.severity === "blocking");
    check.count("alert subsets");
    for (const blocked of [false, true]) {
      for (const approvalRequired of [true, false, undefined, null, "true", 1]) {
        const candidate = { ...proposalBase, alerts, blocked, approvalRequired };
        check.count("prescription schema cases");
        check.require(
          isProposal(candidate) === (approvalRequired === true && (!requiredBlock || blocked)),
          candidate,
          "PrescriptionProposal accepted invalid safety flags or rejected valid flags",
        );
      }
    }

    for (const attempt of ["direct", "approved", "stale"] satisfies IssuanceAttempt[]) {
      const input = { alerts, attempt };
      const verify = async (evaluate: RxEvaluate, model: boolean) => {
        let issued = 0;
        const result = await evaluate(structuredClone(input), () => {
          issued++;
        });
        const example = { input, result, issued };
        check.require(isProposal(result.proposal), example, "Invalid PrescriptionProposal");
        const actualBlock = result.proposal.alerts.some(({ severity }) => severity === "blocking");
        check.require(
          actualBlock === requiredBlock,
          example,
          "Evaluated prescription did not provide the expected blocking alert state",
        );
        if (model) {
          check.require(
            isDeepStrictEqual(result.proposal.alerts, alerts),
            example,
            "Model changed the alert set",
          );
        }
        check.require(
          Object.is(result.canEmitDirectly, false),
          example,
          "Prescription proposal offers direct issuance",
        );
        check.require(
          !(requiredBlock || actualBlock) || result.proposal.blocked,
          example,
          "Blocking alert did not hard-lock the prescription",
        );
        check.require(
          issued === Number(attempt === "approved" && !result.proposal.blocked),
          example,
          "Prescription issued outside an eligible approval",
        );
      };
      await check.run("issuance cases", input, () => verify(evaluateRxModel, true));
      if (rxEvaluate)
        await check.run("live issuance cases", input, () => verify(rxEvaluate, false));
    }
  }

  if (liveRxEvaluate) {
    type Patient = Parameters<LiveRxEvaluate>[0]["patient"];
    const patient: Patient = {
      ...proposalContext,
      ageYears: 65,
      sex: "female",
      pregnant: false,
      unstableCreatinine: false,
      kidneyReplacementTherapy: false,
      activeAllergies: [],
      activeMedications: [],
      serumCreatinineMgDl: 0.8,
    };
    const fixtures = [
      {
        protocolId: "faringoamigdalite-estreptococica",
        patient: { ...patient, activeAllergies: [{ substance: "Beta-lactâmicos" }] },
        blockingCode: "cross_reactive_allergy",
      },
      {
        protocolId: "diabetes-tipo-2-inicial",
        patient: { ...patient, activeMedications: [{ name: "Glifage XR 500 mg" }] },
        blockingCode: "duplicate_therapy",
      },
      {
        protocolId: "hipertensao-inicial",
        patient: { ...patient, pregnant: true },
        blockingCode: "pregnancy",
      },
      {
        protocolId: "diabetes-tipo-2-inicial",
        patient: { ...patient, serumCreatinineMgDl: 2.5 },
        blockingCode: "renal_block",
      },
      {
        protocolId: "pielonefrite-aguda",
        patient: { ...patient, activeMedications: [{ name: "Amiodarona" }] },
        blockingCode: "qt_interaction",
      },
      {
        protocolId: "ref-anafilaxia",
        patient,
        blockingCode: "catalog_issuance_blocked",
      },
      {
        protocolId: "ref-cetoacidose-diabetica-na-pediatria",
        patient: { ...patient, ageYears: 8, weightKg: 22 },
        blockingCode: "catalog_issuance_blocked",
      },
      {
        protocolId: "pneumonia-comunitaria",
        patient: { ...patient, ageYears: 8, weightKg: 22 },
        blockingCode: "adult_protocol",
      },
      { protocolId: "diabetes-tipo-2-inicial", patient, blockingCode: undefined },
    ] satisfies readonly (Parameters<LiveRxEvaluate>[0] & { blockingCode: string | undefined })[];
    for (const { blockingCode, ...input } of fixtures) {
      await check.run("live protocol cases", input, async () => {
        const proposal = await liveRxEvaluate({ ...input, now: createdAt });
        const example = { input, proposal };
        const blocking = proposal.alerts.filter(({ severity }) => severity === "blocking");
        check.require(
          isProposal(proposal) &&
            proposal.protocolId === input.protocolId &&
            proposal.patientId === input.patient.patientId &&
            proposal.encounterId === input.patient.encounterId &&
            proposal.approvalRequired,
          example,
          "Live protocol must return an approval-required proposal linked to the encounter",
        );
        check.require(
          proposal.blocked === (blockingCode !== undefined) &&
            (blockingCode
              ? blocking.some(({ code }) => code === blockingCode) &&
                proposal.medications.length === 0
              : blocking.length === 0 && proposal.medications.length > 0),
          example,
          "Live protocol returned the wrong blocking alert, lock, or medications",
        );
      });
    }
  }
  return check;
}
