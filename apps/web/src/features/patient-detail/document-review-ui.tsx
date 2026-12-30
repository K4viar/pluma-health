import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "../../lib/api";
import { listReviewLetterheads } from "../../lib/api/encounter-documents";
import { Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import {
  canonicalReviewSections,
  documentModeDescriptions,
  documentModeLabels,
  type DocumentReviewSubject,
  type ReviewOptions,
} from "@pluma/client-runtime/document-review-ui";
import { keyedJsonItems } from "@pluma/ui";
import type { DocumentReviewResult } from "@pluma/contracts/clinical/document-review";

export function DocumentReviewOptions({
  options,
  subject,
  onChange,
  needsCompanion = false,
  amendment = false,
  disabled = false,
}: {
  options: ReviewOptions;
  subject: DocumentReviewSubject;
  onChange: (value: ReviewOptions) => void;
  needsCompanion?: boolean;
  amendment?: boolean;
  disabled?: boolean;
}) {
  const update = (patch: Partial<ReviewOptions>) => onChange({ ...options, ...patch });
  const layouts = useQuery({
    queryKey: [...queryKeys.letterheads, "review-options"],
    queryFn: listReviewLetterheads,
    enabled: options.mode !== "clinical_record",
  });
  const available = layouts.data?.letterheads ?? [];
  const selectedLayout = options.layout;
  const staleLayout =
    !!selectedLayout &&
    layouts.isSuccess &&
    !available.some(
      (item) =>
        item.letterheadId === selectedLayout.letterheadId &&
        item.sourceHead === selectedLayout.sourceHead,
    );
  const chooseMode = (mode: string) => {
    if (mode === "clinical_record" || mode === "paper" || mode === "electronic_candidate")
      update({
        mode,
        layout: null,
        checkedDemographicsHead: null,
        requesterChecked: false,
        companionChecked: false,
      });
  };
  return (
    <fieldset
      className="grid gap-2 rounded-md border border-clinical-border p-3"
      disabled={disabled}
    >
      <legend className="px-1 text-sm font-semibold">Modalidade da emissão</legend>
      <Field label="Destino do documento">
        <Select value={options.mode} onChange={(event) => chooseMode(event.target.value)}>
          {Object.entries(documentModeLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <p className="text-xs text-clinical-muted">{documentModeDescriptions[options.mode]}</p>
      {options.mode !== "clinical_record" && (
        <>
          <Field label="Timbrado decorativo (opcional)">
            <Select
              value={staleLayout ? "__stale" : (options.layout?.letterheadId ?? "")}
              onChange={(event) => {
                const selected = available.find((item) => item.letterheadId === event.target.value);
                update({ layout: selected ?? null });
              }}
            >
              <option value="">Sem timbrado adicional</option>
              {staleLayout && (
                <option value="__stale" disabled>
                  Timbrado alterado; escolha novamente
                </option>
              )}
              {available.map((item) => (
                <option key={item.letterheadId} value={item.letterheadId}>
                  {item.name} · {item.clinicName}
                </option>
              ))}
            </Select>
          </Field>
          {options.layout && (
            <p className="text-xs text-clinical-muted">
              {options.layout.hasLogo ? "Com logomarca" : "Sem logomarca"} · margem{" "}
              {options.layout.marginMm} mm. Identidade médica vem do perfil conferido, não do
              timbrado.
            </p>
          )}
          {staleLayout && (
            <p role="alert">O timbrado selecionado mudou. Escolha novamente antes de revisar.</p>
          )}
          {layouts.isError && (
            <div className="grid gap-1">
              <p role="alert">
                Não foi possível consultar timbrados. Você pode usar o documento sem decoração.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void layouts.refetch()}
              >
                Tentar novamente
              </Button>
            </div>
          )}
          <div className="text-sm">
            Paciente: <strong>{subject.name}</strong> · CPF {subject.cpf ?? "Não informado"}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={
                !!subject.sourceHead && options.checkedDemographicsHead === subject.sourceHead
              }
              disabled={!subject.sourceHead}
              onChange={(event) =>
                update({
                  checkedDemographicsHead: event.target.checked ? subject.sourceHead : null,
                })
              }
            />
            Conferi o documento oficial com foto e o CPF deste paciente.
          </label>
          <Field label="Quem solicita o documento">
            <Select
              value={options.requesterKind}
              onChange={(event) =>
                update({
                  requesterKind:
                    event.target.value === "legal_representative" ? "legal_representative" : "self",
                  requesterChecked: false,
                })
              }
            >
              <option value="self">O próprio paciente</option>
              <option value="legal_representative">Representante legal</option>
            </Select>
          </Field>
          {options.requesterKind === "legal_representative" && (
            <>
              <Field label="Nome do representante legal">
                <Input
                  value={options.requesterName}
                  onChange={(event) =>
                    update({ requesterName: event.target.value, requesterChecked: false })
                  }
                />
              </Field>
              <Field label="CPF do representante legal">
                <Input
                  value={options.requesterCpf}
                  onChange={(event) =>
                    update({ requesterCpf: event.target.value, requesterChecked: false })
                  }
                />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={options.requesterChecked}
                  onChange={(event) => update({ requesterChecked: event.target.checked })}
                />
                Conferi documento oficial com foto, CPF e representação legal.
              </label>
            </>
          )}
          {needsCompanion && (
            <>
              <Field label="Nome do acompanhante">
                <Input
                  value={options.companionName}
                  onChange={(event) =>
                    update({ companionName: event.target.value, companionChecked: false })
                  }
                />
              </Field>
              <Field label="CPF do acompanhante">
                <Input
                  value={options.companionCpf}
                  onChange={(event) =>
                    update({ companionCpf: event.target.value, companionChecked: false })
                  }
                />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={options.companionChecked}
                  onChange={(event) => update({ companionChecked: event.target.checked })}
                />
                Conferi documento oficial com foto e CPF do acompanhante.
              </label>
            </>
          )}
        </>
      )}
      {amendment && (
        <Field label="Motivo da alteração">
          <Textarea
            value={options.amendmentReason}
            onChange={(event) => update({ amendmentReason: event.target.value })}
          />
        </Field>
      )}
    </fieldset>
  );
}

export function CanonicalDocumentReview({ review }: { review: DocumentReviewResult }) {
  return (
    <div className="grid gap-2">
      {keyedJsonItems(canonicalReviewSections(review)).map(({ item: { title, lines }, key }) => (
        <section key={key} className="rounded-md border border-clinical-border p-3">
          {title && <h3 className="font-medium">{title}</h3>}
          {keyedJsonItems(lines).map(({ item: line, key: lineKey }) => (
            <p className="whitespace-pre-wrap break-words" key={lineKey}>
              {line}
            </p>
          ))}
        </section>
      ))}
      {keyedJsonItems(review.issues).map(({ item: { message, reference, severity }, key }) => (
        <p
          key={key}
          role={severity === "blocking" ? "alert" : undefined}
          className={severity === "blocking" ? "text-clinical-danger-ink" : "text-clinical-muted"}
        >
          {severity === "blocking"
            ? "Emissão bloqueada: "
            : severity === "warning"
              ? "Atenção: "
              : ""}
          {message}
          {reference && <> · {reference}</>}
        </p>
      ))}
    </div>
  );
}
