import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import {
  extractProtocolDraftOptions,
  filterRxCatalog,
  isReferenceProtocol,
  parsePediatricFields,
  pediatricFields,
  pediatricModes,
  pediatricResultText,
  pediatricRules,
  rxAuditLabel,
  rxSettingLabel,
  rxSettings,
  rxSpecialties,
  splitProtocolEntries,
  suggestReferenceProtocols,
  type RxDraftOption,
  type RxSuggestionContext,
} from "@pluma/client-runtime/rx-library";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FilePlus2, Sparkles, Star } from "lucide-react";
import { useState } from "react";
import { CardSkeleton } from "../../components/page-skeleton";
import { Button, Field, Input, Select } from "../../components/ui/primitives";
import { checkPediatric, getPediatricWeight, listRxCatalog, queryKeys } from "../../lib/api";
import { useFavoriteRxProtocols } from "../../lib/rx-preferences";

const emptyCatalog: readonly RxProtocol[] = [];

export type RxDraftApplication = {
  readonly protocolName: string;
  readonly isReference: boolean;
  readonly option: RxDraftOption;
};

export function RxLibrary({
  patientId,
  consultationId,
  canWrite,
  clinicalContext,
  onApplyDraft,
}: {
  patientId: string;
  consultationId: string | null;
  canWrite: boolean;
  clinicalContext?: RxSuggestionContext;
  onApplyDraft?: (application: RxDraftApplication) => void;
}) {
  const [open, setOpen] = useState(false);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  return (
    <details
      className="mb-4 min-w-0 rounded-md border border-clinical-border p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium focus-visible:ring-2">
        Biblioteca de prescrições
      </summary>
      {open ? (
        <div className="mt-3 grid min-w-0 gap-4">
          <Catalog
            canWrite={canWrite}
            {...(clinicalContext ? { clinicalContext } : {})}
            {...(onApplyDraft ? { onApplyDraft } : {})}
          />
          {canWrite ? (
            <>
              <Button
                variant="secondary"
                aria-expanded={calculatorOpen}
                onClick={() => setCalculatorOpen(!calculatorOpen)}
              >
                {calculatorOpen ? "Fechar conferência pediátrica" : "Conferência pediátrica"}
              </Button>
              {calculatorOpen ? (
                <PediatricCheck
                  key={`${patientId}:${consultationId}`}
                  patientId={patientId}
                  consultationId={consultationId}
                />
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

function Catalog({
  canWrite,
  clinicalContext,
  onApplyDraft,
}: {
  canWrite: boolean;
  clinicalContext?: RxSuggestionContext;
  onApplyDraft?: (application: RxDraftApplication) => void;
}) {
  const catalog = useQuery({ queryKey: ["rx-catalog"], queryFn: listRxCatalog });
  const { favoriteIds, isFavorite, toggleFavorite } = useFavoriteRxProtocols();
  const [setting, setSetting] = useState<(typeof rxSettings)[number][0]>("");
  const [specialty, setSpecialty] = useState("");
  const [query, setQuery] = useState("");
  const [drug, setDrug] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const all = catalog.data?.protocols ?? emptyCatalog;
  const matches = filterRxCatalog(all, { setting, specialty, query, drug, favoriteIds });
  const selected = matches.find(({ protocolId }) => protocolId === selectedId);
  const suggestions = clinicalContext
    ? suggestReferenceProtocols(all, { ...clinicalContext, maxResults: 4 })
    : [];
  const favorites = all.filter((item) => favoriteIds.has(item.protocolId)).slice(0, 6);

  return (
    <div className="grid min-w-0 gap-3">
      <Field label="Buscar protocolo">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} />
      </Field>
      <details className="min-w-0">
        <summary className="min-h-9 cursor-pointer list-none rounded-sm py-1 text-sm font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
          Filtrar
        </summary>
        <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
          <Field label="Buscar fármaco">
            <Input value={drug} onChange={(event) => setDrug(event.target.value)} />
          </Field>
          <Field label="Cenário">
            <Select
              aria-label="Cenário"
              value={setting}
              onChange={(event) => {
                const value = event.target.value;
                setSetting(rxSettings.find(([id]) => id === value)?.[0] ?? "");
              }}
            >
              {rxSettings.map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Especialidade">
            <Select
              className="min-w-0"
              aria-label="Especialidade"
              value={specialty}
              onChange={(event) => setSpecialty(event.target.value)}
            >
              <option value="">Todas as especialidades</option>
              {rxSpecialties(all).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </Select>
          </Field>
        </div>
      </details>
      {suggestions.length > 0 && !query && !drug && !setting && !specialty ? (
        <div className="grid gap-1.5 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-clinical-muted">
            <Sparkles size={13} aria-hidden="true" className="text-clinical-primary" />
            Sugestões para este contexto clínico
          </div>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map(({ protocol }) => (
              <Button
                key={protocol.protocolId}
                type="button"
                size="sm"
                variant={selected?.protocolId === protocol.protocolId ? "primary" : "secondary"}
                onClick={() => setSelectedId(protocol.protocolId)}
              >
                {protocol.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {favorites.length > 0 && !query && !drug && !setting && !specialty ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-clinical-muted">
          <Star size={12} aria-hidden="true" className="fill-current text-clinical-warning" />
          <span>Favoritos:</span>
          {favorites.map((protocol) => (
            <Button
              key={protocol.protocolId}
              type="button"
              size="sm"
              variant={selected?.protocolId === protocol.protocolId ? "primary" : "ghost"}
              onClick={() => setSelectedId(protocol.protocolId)}
            >
              {protocol.name}
            </Button>
          ))}
        </div>
      ) : null}
      {catalog.isPending && <CardSkeleton cards={2} />}
      {catalog.error && <p role="alert">{catalog.error.message}</p>}
      {catalog.isSuccess ? (
        <Field label="Protocolo">
          <Select
            className="min-w-0"
            aria-label="Protocolo"
            value={selected?.protocolId ?? ""}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            <option value="">
              {matches.length ? "Selecione um protocolo" : "Nenhum protocolo encontrado"}
            </option>
            {matches.map(({ protocolId, name }) => (
              <option key={protocolId} value={protocolId}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {selected ? (
        <CatalogDetails
          protocol={selected}
          favorite={isFavorite(selected.protocolId)}
          onToggleFavorite={() => toggleFavorite(selected.protocolId)}
          canWrite={canWrite}
          {...(onApplyDraft ? { onApplyDraft } : {})}
        />
      ) : null}
    </div>
  );
}

function CatalogDetails({
  protocol,
  favorite,
  onToggleFavorite,
  canWrite,
  onApplyDraft,
}: {
  protocol: RxProtocol;
  favorite: boolean;
  onToggleFavorite: () => void;
  canWrite: boolean;
  onApplyDraft?: (application: RxDraftApplication) => void;
}) {
  const options = extractProtocolDraftOptions(protocol);
  const { readable, quarantined } = splitProtocolEntries(protocol);
  const isReference = isReferenceProtocol(protocol);

  return (
    <article className="grid min-w-0 gap-3 rounded border border-clinical-border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-1">
          <h3 className="font-semibold text-clinical-text">{protocol.name}</h3>
          <p className="text-xs text-clinical-muted">
            {rxSettingLabel(protocol.careSetting)} · {rxAuditLabel(protocol)}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={favorite}
          onClick={onToggleFavorite}
        >
          <Star size={14} className={favorite ? "fill-current text-clinical-warning" : ""} />
          {favorite ? "Favorito" : "Favoritar"}
        </Button>
      </div>
      {protocol.indications && protocol.indications !== protocol.name ? (
        <p className="text-xs text-clinical-muted">{protocol.indications}</p>
      ) : null}
      {protocol.sourcePages?.length ? (
        <p className="text-xs text-clinical-muted">
          Páginas do guia {protocol.sourcePages.map(({ page }) => page).join(", ")}
        </p>
      ) : null}
      {protocol.medicationMentions?.length ? (
        <p className="text-xs text-clinical-muted">
          Fármacos citados · {protocol.medicationMentions.map(({ dcb }) => dcb).join(", ")}
        </p>
      ) : null}
      {protocol.redFlags?.map((flag) => (
        <p className="whitespace-pre-wrap text-clinical-danger-ink" key={flag}>
          {flag}
        </p>
      ))}
      {protocol.drugs.map((drug) => (
        <div
          key={drug.dcb}
          className="rounded border border-clinical-border bg-clinical-surface-subtle p-2"
        >
          <p className="font-medium">
            {drug.dcb} · {drug.dose.value} {drug.dose.unit} · {drug.route} · {drug.frequency} ·{" "}
            {drug.duration}
          </p>
          {drug.presentation ? (
            <p className="text-xs text-clinical-muted">{drug.presentation}</p>
          ) : null}
          {drug.dilutionOrAdministration ? (
            <p className="text-xs text-clinical-muted">{drug.dilutionOrAdministration}</p>
          ) : null}
          {drug.infusionRate ? (
            <p className="text-xs text-clinical-muted">{drug.infusionRate}</p>
          ) : null}
        </div>
      ))}
      {options.length > 0 && canWrite && onApplyDraft ? (
        <div className="grid gap-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            Esquemas para rascunho (revisão obrigatória)
          </div>
          {options.map((option) => (
            <div
              key={option.id}
              className="grid gap-1.5 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-clinical-text">{option.medicationName}</div>
                  <p className="pt-0.5 text-xs text-clinical-muted">
                    {[option.dosage, option.route, option.frequency, option.duration]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    onApplyDraft({
                      protocolName: protocol.name,
                      isReference,
                      option,
                    })
                  }
                >
                  <FilePlus2 size={14} />
                  Preencher rascunho
                </Button>
              </div>
              {option.instructions ? (
                <p className="text-xs text-clinical-muted">{option.instructions}</p>
              ) : null}
              {option.caution ? (
                <p className="rounded border border-clinical-warning/35 bg-clinical-warning-surface px-2 py-1 text-xs text-clinical-warning-ink">
                  {option.caution}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {readable.map((entry) => (
        <details key={entry.id} className="min-w-0">
          <summary className="cursor-pointer font-medium focus-visible:ring-2">
            {entry.title}
          </summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-clinical-text">{entry.text}</p>
        </details>
      ))}
      {quarantined.length > 0 ? (
        <details className="min-w-0 rounded border border-clinical-border bg-clinical-surface-subtle p-2 text-xs text-clinical-muted">
          <summary className="cursor-pointer font-medium text-clinical-text focus-visible:ring-2">
            Trechos em quarentena ({quarantined.length})
          </summary>
          <ul className="mt-2 grid gap-1.5">
            {quarantined.map((entry) => (
              <li key={entry.id}>
                <span className="font-medium text-clinical-text">{entry.title}:</span>{" "}
                {entry.quarantine?.reason ?? "Retido para revisão clínica."}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {protocol.auditItems?.length ? (
        <details>
          <summary className="cursor-pointer font-medium focus-visible:ring-2">
            Itens de auditoria
          </summary>
          <ul className="grid gap-3 py-2">
            {protocol.auditItems.map((item) => (
              <li key={item.id}>
                <p className="font-medium">
                  {item.name} · {item.result}
                </p>
                <p>{item.humanApproved ? "Aprovação humana registrada" : "Sem aprovação humana"}</p>
                <p>
                  {item.guideLocation} · {item.evidenceLocation}
                </p>
                <p>{item.scope}</p>
                <p className="text-xs text-clinical-muted">Código de auditoria: {item.id}</p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}

function PediatricCheck({
  patientId,
  consultationId,
}: {
  patientId: string;
  consultationId: string | null;
}) {
  const weight = useQuery({
    queryKey: [...queryKeys.vitalSigns(patientId), "pediatric-weight", consultationId],
    queryFn: () => getPediatricWeight(patientId, consultationId ?? undefined),
  });
  const [kind, setKind] = useState<(typeof pediatricModes)[number][0]>("medication");
  const [rule, setRule] = useState<(typeof pediatricRules)[number][0]>("per_dose");
  const [fields, setFields] = useState<Record<string, string>>({});
  const recordedWeight = weight.data?.weightKg;
  const manualWeight = fields.weightKg !== undefined;
  const values = { ...fields, weightKg: fields.weightKg ?? String(recordedWeight ?? "") };
  const check = useMutation({
    mutationKey: ["pediatric-check", values.weightKg],
    mutationFn: async (input: typeof values) =>
      checkPediatric(parsePediatricFields(kind, rule, input)),
  });
  const weightReady = manualWeight || (!weight.isFetching && !weight.isError);
  const currentCheck = weightReady && check.variables?.weightKg === values.weightKg;
  const useChartWeight = () => {
    const next = { ...fields };
    delete next.weightKg;
    setFields(next);
    check.reset();
  };
  return (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (weightReady) check.mutate(values);
      }}
    >
      <p className="text-sm">
        Conferência aritmética. Use os parâmetros de uma fonte aplicável. Confirme o peso atual e
        cada limite antes de usar o resultado.
      </p>
      <Field label="Tipo de cálculo">
        <Select
          aria-label="Tipo de cálculo"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value === "volume" ? "volume" : "medication");
            check.reset();
          }}
        >
          {pediatricModes.map(([id, title]) => (
            <option value={id} key={id}>
              {title}
            </option>
          ))}
        </Select>
      </Field>
      {kind === "medication" ? (
        <Field label="Regra da fonte">
          <Select
            aria-label="Regra da fonte"
            value={rule}
            onChange={(event) => {
              setRule(event.target.value === "per_day" ? "per_day" : "per_dose");
              check.reset();
            }}
          >
            {pediatricRules.map(([id, title]) => (
              <option value={id} key={id}>
                {title}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {weight.data?.measuredAt ? (
        <p className="text-sm">
          Peso do prontuário: {recordedWeight} kg, registrado em{" "}
          {new Date(weight.data.measuredAt).toLocaleString("pt-BR")}.
        </p>
      ) : null}
      {manualWeight ? (
        <div className="grid gap-1 text-sm">
          Peso informado manualmente para esta conferência.
          {recordedWeight != null ? (
            <Button type="button" variant="secondary" onClick={useChartWeight}>
              Usar peso do prontuário
            </Button>
          ) : null}
        </div>
      ) : null}
      {weight.error ? <p role="alert">{weight.error.message}</p> : null}
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        {pediatricFields(kind).map(([name, label, type]) => (
          <Field label={label} key={name}>
            <Input
              type={type === "url" ? "url" : "text"}
              inputMode={type === "decimal" ? "decimal" : undefined}
              value={name === "weightKg" ? values.weightKg : (fields[name] ?? "")}
              onChange={(event) => {
                setFields({ ...fields, [name]: event.target.value });
                check.reset();
              }}
            />
          </Field>
        ))}
      </div>
      <Button type="submit" disabled={!weightReady || check.isPending}>
        Conferir cálculo
      </Button>
      {currentCheck && check.error ? <p role="alert">{check.error.message}</p> : null}
      {currentCheck && check.data ? <output>{pediatricResultText(check.data)}</output> : null}
    </form>
  );
}
