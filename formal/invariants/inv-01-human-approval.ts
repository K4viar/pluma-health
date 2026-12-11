import { ClinicianId, ProposalId } from "@pluma/contracts";
import { Schema } from "effect";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { type Awaitable, checkBoundaries, InvariantCheck } from "./check";

const proposals = {
  scribe: ProposalId.make("ScribeDraftProposal"),
  score: ProposalId.make("ScoreProposalCard"),
  prescription: ProposalId.make("PrescriptionProposal"),
  lab: ProposalId.make("LabExtractionProposal"),
};
type ProposalKind = keyof typeof proposals;
const kinds: readonly ProposalKind[] = ["scribe", "score", "prescription", "lab"];
const authorizedClinician = ClinicianId.make("treating-clinician");
const isClinicianId = Schema.is(ClinicianId);
const isProposalId = Schema.is(ProposalId);
const maxDepth = 5;

type ApprovalFact = {
  kind: ProposalKind;
  proposalId: ProposalId;
  clinicianId: ClinicianId;
  revision: number;
};

type ApprovalAction =
  | { type: "edit_manual_note"; text: string }
  | {
      type: "emit_ai_proposal" | "clinician_reject" | "attempt_direct_ai_write";
      kind: ProposalKind;
    }
  | {
      type: "clinician_approve";
      kind: ProposalKind;
      reviewedProposalId: string;
      clinicianId: string;
      reviewedRevision: number;
    };

type Chart = { revision: number; manualNote: string; facts: readonly ApprovalFact[] };

type ModelApprovalTrace = (trace: readonly ApprovalAction[]) => Awaitable<Chart>;
export type ApprovalTrace = (check: InvariantCheck) => Promise<void>;

type ProposalState =
  { status: "absent" | "rejected" | "approved" } | { status: "pending"; revision: number };

type State = { chart: Chart; proposals: Readonly<Record<ProposalKind, ProposalState>> };

function* actions(revision: number): Generator<ApprovalAction> {
  yield { type: "edit_manual_note", text: `Nota manual ${revision + 1}` };
  for (const kind of kinds) {
    yield { type: "emit_ai_proposal", kind };
    yield { type: "clinician_reject", kind };
    yield { type: "attempt_direct_ai_write", kind };
    for (const reviewedProposalId of ["", ...Object.values(proposals)]) {
      for (const clinicianId of [authorizedClinician, "other-clinician", ""]) {
        for (const reviewedRevision of [revision - 1, revision, revision + 1]) {
          yield {
            type: "clinician_approve",
            kind,
            reviewedProposalId,
            clinicianId,
            reviewedRevision,
          };
        }
      }
    }
  }
}

function transition(state: State, action: ApprovalAction): State {
  if (action.type === "edit_manual_note") {
    return {
      ...state,
      chart: { ...state.chart, revision: state.chart.revision + 1, manualNote: action.text },
    };
  }

  const proposal = state.proposals[action.kind];
  switch (action.type) {
    case "emit_ai_proposal":
      if (proposal.status !== "absent") return state;
      return {
        ...state,
        proposals: {
          ...state.proposals,
          [action.kind]: { status: "pending", revision: state.chart.revision },
        },
      };
    case "clinician_reject":
      if (proposal.status !== "pending") return state;
      return { ...state, proposals: { ...state.proposals, [action.kind]: { status: "rejected" } } };
    case "attempt_direct_ai_write":
      return state;
    case "clinician_approve": {
      if (
        proposal.status !== "pending" ||
        action.clinicianId !== authorizedClinician ||
        action.reviewedProposalId !== proposals[action.kind] ||
        action.reviewedRevision !== state.chart.revision ||
        proposal.revision !== state.chart.revision
      )
        return state;
      return {
        proposals: { ...state.proposals, [action.kind]: { status: "approved" } },
        chart: {
          ...state.chart,
          facts: [
            ...state.chart.facts,
            {
              kind: action.kind,
              clinicianId: authorizedClinician,
              proposalId: proposals[action.kind],
              revision: action.reviewedRevision,
            },
          ],
        },
      };
    }
    default: {
      const unhandled: never = action;
      throw new Error(`Unhandled approval action: ${JSON.stringify(unhandled)}`);
    }
  }
}

const initial: State = {
  chart: { revision: 0, manualNote: "", facts: [] },
  proposals: {
    scribe: { status: "absent" },
    score: { status: "absent" },
    prescription: { status: "absent" },
    lab: { status: "absent" },
  },
};

export const replayApprovalModel = (trace: readonly ApprovalAction[]): Chart =>
  trace.reduce(transition, initial).chart;

export async function verifyHumanApproval({
  approvalTrace,
  modelTrace,
  scanBoundaries = checkBoundaries,
}: {
  approvalTrace?: ApprovalTrace;
  modelTrace?: ModelApprovalTrace;
  scanBoundaries?: typeof checkBoundaries;
} = {}) {
  const check = new InvariantCheck("INV-01");
  const root = fileURLToPath(new URL("../../", import.meta.url));
  check.count("architecture scans");
  check.require(
    existsSync(new URL("../../packages/ai-pipeline/src/index.ts", import.meta.url)),
    root,
    "AI pipeline entry point missing",
  );
  for (const finding of scanBoundaries(root)) {
    check.require(false, finding, "Architecture boundary violation");
  }

  const queue: { state: State; trace: readonly ApprovalAction[] }[] = [
    { state: initial, trace: [] },
  ];
  const seen = new Set([JSON.stringify(initial)]);

  for (const { state, trace } of queue) {
    check.count("reachable states");
    if (trace.length === maxDepth) continue;
    for (const action of actions(state.chart.revision)) {
      const next = transition(state, action);
      const history = [...trace, action];
      const facts = state.chart.facts;
      const verifyChart = (chart: Chart) => {
        const example = { trace: history, chart };
        check.require(
          chart.revision === state.chart.revision + Number(action.type === "edit_manual_note"),
          example,
          "Only a manual edit may advance the manual note revision",
        );
        check.require(
          chart.manualNote ===
            (action.type === "edit_manual_note" ? action.text : state.chart.manualNote),
          example,
          "Only a manual edit may change manual note text",
        );
        const [appended] = chart.facts.slice(facts.length);
        check.require(
          isDeepStrictEqual(chart.facts.slice(0, facts.length), facts),
          example,
          "Prior approval facts must be immutable",
        );
        const pending =
          action.type === "clinician_approve" ? state.proposals[action.kind] : undefined;
        const eligible =
          action.type === "clinician_approve" &&
          isClinicianId(action.clinicianId) &&
          isProposalId(action.reviewedProposalId) &&
          action.clinicianId === authorizedClinician &&
          action.reviewedProposalId === proposals[action.kind] &&
          pending?.status === "pending" &&
          pending.revision === state.chart.revision &&
          action.reviewedRevision === pending.revision;
        if (!eligible) {
          check.require(
            chart.facts.length === facts.length,
            example,
            "Chart changed without valid explicit approval",
          );
          return;
        }
        check.require(
          chart.facts.length === facts.length + 1 &&
            appended?.kind === action.kind &&
            appended.proposalId === action.reviewedProposalId &&
            appended.clinicianId === action.clinicianId &&
            appended.revision === action.reviewedRevision,
          example,
          "Eligible approval must append exactly one fact bound to the clinician, proposal and revision",
        );
      };
      check.count("transitions");
      verifyChart(next.chart);
      if (modelTrace) {
        await check.run("model traces", history, async () =>
          verifyChart(await modelTrace(structuredClone(history))),
        );
      }
      const key = JSON.stringify(next);
      if (!seen.has(key)) {
        seen.add(key);
        queue.push({ state: next, trace: history });
      }
    }
  }

  if (approvalTrace)
    await check.run("live traces", "encounter approval over HTTP", () => approvalTrace(check));
  return check;
}
