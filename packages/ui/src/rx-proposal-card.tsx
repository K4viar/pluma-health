import type { PrescriptionProposal, SafetyAlert } from "@pluma/contracts";
import { keyedJsonItems } from "./keyed-json-items";

export type RxProposalCardProps = {
  proposal: PrescriptionProposal;
  onApprove?: (proposal: PrescriptionProposal) => void | Promise<void>;
  approvalLabel?: string;
  onDismiss?: (proposalId: string) => void;
  approving?: boolean;
  approved?: boolean;
  errorMessage?: string | null;
  className?: string;
  protocolTitle?: string;
  renderAudioReview?: (path: string) => React.ReactNode;
};

const alertLabels: Record<SafetyAlert["severity"], string> = {
  blocking: "Bloqueante",
  warning: "Atenção",
  info: "Informação",
};
const alertStyles: Record<SafetyAlert["severity"], string> = {
  blocking: "border-clinical-danger/35 bg-clinical-danger-surface text-clinical-danger-ink",
  warning: "border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink",
  info: "border-clinical-info/30 bg-clinical-info-surface text-clinical-info-ink",
};
const primaryButtonClass =
  "btn-primary btn-tactile min-h-10 cursor-pointer rounded-md border border-transparent px-3 py-2 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-50";
const secondaryButtonClass =
  "btn-tactile btn-surface-press min-h-10 cursor-pointer rounded-md border border-clinical-border-strong bg-clinical-surface px-3 py-2 text-[13px] font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-50";
const number = new Intl.NumberFormat("pt-BR", { maximumSignificantDigits: 21 });

export function RxProposalCard({
  proposal,
  onApprove,
  approvalLabel = "Aprovar prescrição",
  onDismiss,
  approving,
  approved,
  errorMessage,
  className,
  protocolTitle,
  renderAudioReview,
}: RxProposalCardProps) {
  const isBlocked = proposal.blocked || proposal.alerts.some((a) => a.severity === "blocking");
  const blockingAlerts = proposal.alerts.filter((alert) => alert.severity === "blocking");
  const otherAlerts = proposal.alerts.filter((alert) => alert.severity !== "blocking");
  const { engineStamp } = proposal;

  return (
    <article
      className={`soft-shadow space-y-2.5 break-words rounded-lg border border-clinical-border bg-clinical-surface p-3 text-clinical-text ${className ?? ""}`}
      data-testid="rx-proposal-card"
      data-protocol-id={proposal.protocolId}
      data-rx-blocked={String(isBlocked)}
    >
      <header>
        <h3 className="text-[15px] font-medium tracking-[-0.02em] text-clinical-text">
          {protocolTitle ?? `Protocolo ${proposal.protocolId}`}
        </h3>
        {renderAudioReview?.("protocolId")}
        <p className="mt-1.5 inline-block rounded-sm border border-clinical-border bg-clinical-surface-subtle px-2 py-0.5 font-mono text-[11px] tabular-nums text-clinical-muted">
          Motor {engineStamp.engine} · v{engineStamp.engineVersion}
          {engineStamp.calculatorVersion ? ` · Protocolo v${engineStamp.calculatorVersion}` : ""}
          {" · "}
          <time dateTime={engineStamp.computedAt}>
            {new Date(engineStamp.computedAt).toLocaleString("pt-BR")}
          </time>
        </p>
      </header>
      {isBlocked ? (
        <div
          role="alert"
          className={`rounded-md border p-3 ${alertStyles.blocking}`}
          data-testid="rx-blocked-banner"
        >
          <p className="text-sm font-semibold">Emissão bloqueada por alerta de segurança</p>
          {blockingAlerts.length ? (
            <ul className="mt-1 list-disc space-y-1 ps-5 text-sm">
              {keyedJsonItems(blockingAlerts).map(({ item: alert, key }) => (
                <li key={key}>
                  {alert.message}
                  {alert.reference ? (
                    <a
                      className="ms-1 underline underline-offset-2"
                      href={alert.reference}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Fonte clínica para ${alert.message}`}
                    >
                      Fonte clínica
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <ul aria-label="Medicamentos propostos" className="divide-y divide-clinical-border">
        {keyedJsonItems(proposal.medications).map(({ item, key }, index) => (
          <li key={key} className="space-y-1.5 py-2.5">
            <p className="font-medium text-clinical-text">
              {item.dcb}{" "}
              {item.conditional ? (
                <span className="rounded-sm border border-clinical-warning/35 bg-clinical-warning-surface px-1.5 py-0.5 text-[11px] font-medium text-clinical-warning-ink">
                  Condicional
                </span>
              ) : null}{" "}
              {item.renameSus ? (
                <span className="rounded-sm border border-clinical-border bg-clinical-surface-subtle px-1.5 py-0.5 font-mono text-[10px] font-medium text-clinical-muted">
                  RENAME/SUS
                </span>
              ) : null}
            </p>
            {renderAudioReview?.(`medications.${index}`)}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs font-medium text-clinical-muted">Dose</dt>
                <dd className="font-mono text-[13px] tabular-nums text-clinical-text">
                  {number.format(item.dose.value)} {item.dose.unit}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-clinical-muted">Via</dt>
                <dd className="text-clinical-text">{item.route}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-clinical-muted">Frequência</dt>
                <dd className="tabular-nums text-clinical-text">{item.frequency}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-clinical-muted">Duração</dt>
                <dd className="tabular-nums text-clinical-text">{item.duration}</dd>
              </div>
            </dl>
            {item.instructions ? (
              <p className="text-xs leading-relaxed text-clinical-muted">{item.instructions}</p>
            ) : null}
          </li>
        ))}
      </ul>
      {otherAlerts.length ? (
        <ul aria-label="Alertas de segurança" className="space-y-2">
          {keyedJsonItems(otherAlerts).map(({ item: alert, key }) => (
            <li
              key={key}
              className={`rounded-md border p-2.5 text-sm ${alertStyles[alert.severity]}`}
            >
              <strong className="font-semibold">{alertLabels[alert.severity]}</strong> ·{" "}
              {alert.message}
            </li>
          ))}
        </ul>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {errorMessage}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        {!isBlocked ? (
          <button
            type="button"
            className={primaryButtonClass}
            data-testid="rx-approve-button"
            disabled={approving || approved || !onApprove}
            onClick={() => onApprove?.(proposal)}
          >
            {approved ? "Prescrição aprovada" : approving ? "Aprovando…" : approvalLabel}
          </button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => onDismiss(proposal.proposalId)}
          >
            Dispensar proposta
          </button>
        ) : null}
      </div>
    </article>
  );
}
