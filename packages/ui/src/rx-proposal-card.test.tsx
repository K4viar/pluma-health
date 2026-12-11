import { expect, test } from "bun:test";
import {
  EncounterId,
  PatientId,
  ProposalId,
  ProtocolId,
  type PrescriptionProposal,
} from "@pluma/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { RxProposalCard } from "./index";

const proposal: PrescriptionProposal = {
  proposalId: ProposalId.make("rx-review"),
  encounterId: EncounterId.make("encounter-1"),
  patientId: PatientId.make("patient-1"),
  protocolId: ProtocolId.make("protocolo-teste"),
  medications: [
    {
      dcb: "Medicamento de teste",
      dose: { value: 0.125, unit: "mg" },
      route: "Oral",
      frequency: "Conforme protocolo de teste",
      duration: "Conforme protocolo de teste",
      renameSus: true,
    },
  ],
  alerts: [],
  blocked: false,
  approvalRequired: true,
  engineStamp: {
    engine: "rx-protocols",
    engineVersion: "1.0.0",
    computedAt: "2026-01-01T00:00:00.000Z",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

test("locks a proposal flagged as blocked, even without a blocking alert", () => {
  const html = renderToStaticMarkup(
    <RxProposalCard proposal={{ ...proposal, blocked: true }} onApprove={() => {}} />,
  );
  expect(html).toContain('data-testid="rx-blocked-banner"');
  expect(html).toContain("Emissão bloqueada por alerta de segurança");
  expect(html).toContain('data-rx-blocked="true"');
  expect(html).not.toContain('data-testid="rx-approve-button"');
});

test("locks a proposal when an alert is blocking even if the blocked flag is false", () => {
  const html = renderToStaticMarkup(
    <RxProposalCard
      proposal={{
        ...proposal,
        alerts: [{ code: "test", severity: "blocking", message: "Motivo de bloqueio de teste" }],
      }}
      onApprove={() => {}}
    />,
  );
  expect(html).toContain('data-testid="rx-blocked-banner"');
  expect(html).toContain("Motivo de bloqueio de teste");
  expect(html).toContain('data-rx-blocked="true"');
  expect(html).not.toContain('data-testid="rx-approve-button"');
});

test("offers explicit approval for an unblocked proposal with an advisory alert", () => {
  let approvals = 0;
  const html = renderToStaticMarkup(
    <RxProposalCard
      proposal={{
        ...proposal,
        alerts: [{ code: "test", severity: "warning", message: "Aviso de teste" }],
      }}
      protocolTitle="Protocolo de teste"
      onApprove={() => {
        approvals += 1;
      }}
    />,
  );
  expect(html).toContain('data-rx-blocked="false"');
  expect(html).toContain('data-protocol-id="protocolo-teste"');
  expect(html).toContain('data-testid="rx-approve-button">Aprovar prescrição</button>');
  expect(html).toContain("Protocolo de teste");
  expect(html).toContain("0,125");
  expect(html).toContain("RENAME/SUS");
  expect(html).not.toContain("Condicional");
  expect(html).toContain("Aviso de teste");
  expect(html).not.toContain('data-testid="rx-blocked-banner"');
  expect(approvals).toBe(0);
});

test("identifies a medication that is conditional", () => {
  const medications = proposal.medications.map((item) => ({ ...item, conditional: true }));
  const html = renderToStaticMarkup(<RxProposalCard proposal={{ ...proposal, medications }} />);
  expect(html).toContain("Condicional");
});
