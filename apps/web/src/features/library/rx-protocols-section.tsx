import {
  extractProtocolDraftOptions,
  filterRxCatalog,
  formatRxConductText,
  isReferenceProtocol,
  rxAuditLabel,
  rxSettingLabel,
  rxSettings,
  rxSpecialties,
  splitProtocolEntries,
  type RxCatalogOrigin,
} from "@pluma/client-runtime/rx-library";
import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import { PulseOnChange, useToast } from "@pluma/ui";
import { AlertTriangle, BookOpen, Copy, Search, Star } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ListSkeleton } from "../../components/page-skeleton";
import { ErrorNotice } from "../ui-feedback";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { listRxCatalog } from "../../lib/api";
import { useFavoriteRxProtocols } from "../../lib/rx-preferences";
import { ClinicalReviewPanel } from "./clinical-review-panel";

const emptyCatalog: readonly RxProtocol[] = [];

type FilterMode = RxCatalogOrigin | "favorites";

export function RxProtocolsSection() {
  const { toast } = useToast();
  const catalog = useQuery({ queryKey: ["rx-catalog"], queryFn: listRxCatalog });
  const { favoriteIds, isFavorite, toggleFavorite } = useFavoriteRxProtocols();
  const [mode, setMode] = useState<FilterMode>("");
  const [setting, setSetting] = useState<(typeof rxSettings)[number][0]>("");
  const [specialty, setSpecialty] = useState("");
  const [query, setQuery] = useState("");
  const [drug, setDrug] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");

  const all = catalog.data?.protocols ?? emptyCatalog;
  const referenceCount = all.filter(isReferenceProtocol).length;
  const validatedCount = all.length - referenceCount;
  const favoritesCount = all.filter((item) => favoriteIds.has(item.protocolId)).length;

  const matches = filterRxCatalog(all, {
    setting,
    specialty,
    query,
    drug,
    origin: mode === "favorites" ? "" : mode,
    favoriteIds,
    onlyFavorites: mode === "favorites",
  });
  const selected =
    matches.find(({ protocolId }) => protocolId === selectedId) ?? matches[0] ?? null;

  const specialties = rxSpecialties(all);
  const specialtyCounts = new Map<string, number>();
  for (const protocol of all) {
    for (const item of protocol.specialties) {
      specialtyCounts.set(item, (specialtyCounts.get(item) ?? 0) + 1);
    }
  }

  async function copyText(text: string, label: string) {
    if (!navigator.clipboard) {
      toast({ title: "Área de transferência indisponível.", tone: "warning" });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${label} copiado.`, tone: "success" });
    } catch {
      toast({ title: "Não foi possível copiar o texto.", tone: "danger" });
    }
  }

  return (
    <section aria-label="Protocolos e anotações de prescrição" className="grid gap-4">
      <Panel className="grid gap-4">
        <SectionHeader title="Protocolos e anotações de prescrição" />

        <fieldset className="flex flex-wrap gap-1.5 border-0 p-0">
          <legend className="sr-only">Origem dos protocolos</legend>
          {(
            [
              ["", `Todos (${all.length})`],
              ["reference", `Referência (${referenceCount})`],
              ["validated", `Validados (${validatedCount})`],
              ["favorites", "Favoritos"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id || "all"}
              type="button"
              size="sm"
              variant={mode === id ? "primary" : "secondary"}
              aria-pressed={mode === id}
              aria-label={id === "favorites" ? `Favoritos (${favoritesCount})` : undefined}
              onClick={() => setMode(id)}
            >
              {id === "favorites" ? (
                <>
                  {"Favoritos ("}
                  <PulseOnChange value={favoritesCount}>{favoritesCount}</PulseOnChange>
                  {")"}
                </>
              ) : (
                label
              )}
            </Button>
          ))}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Buscar protocolo ou sintoma">
            <div className="relative">
              <Search
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-clinical-muted"
              />
              <Input
                className="pl-9"
                placeholder="Ex.: ureterolitíase, herpes, FA, SCAPE..."
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </Field>
          <Field label="Filtrar por fármaco">
            <Input
              placeholder="Ex.: amoxicilina, losartana, morfina..."
              value={drug}
              onChange={(event) => setDrug(event.target.value)}
            />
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
              aria-label="Especialidade"
              value={specialty}
              onChange={(event) => setSpecialty(event.target.value)}
            >
              <option value="">Todas as especialidades ({specialties.length})</option>
              {specialties.map((name) => (
                <option key={name} value={name}>
                  {name} ({specialtyCounts.get(name) ?? 0})
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Panel>

      {catalog.isPending ? (
        <Panel>
          <ListSkeleton rows={6} />
        </Panel>
      ) : catalog.error ? (
        <ErrorNotice
          error={catalog.error}
          message="Não foi possível carregar os protocolos de prescrição."
          onRetry={() => void catalog.refetch()}
        />
      ) : matches.length === 0 ? (
        <Panel>
          <EmptyState>
            <p>Nenhum protocolo corresponde aos filtros selecionados.</p>
            <Button
              variant="secondary"
              onClick={() => {
                setMode("");
                setSetting("");
                setSpecialty("");
                setQuery("");
                setDrug("");
              }}
            >
              Limpar filtros
            </Button>
          </EmptyState>
        </Panel>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,0.88fr)_1.4fr]">
          <Panel className="grid gap-2">
            <div className="flex items-center justify-between gap-2 text-xs text-clinical-muted">
              {/* Unfiltered, the total already sits in "Todos (N)" above. */}
              <span>
                {query || drug || setting || specialty || mode
                  ? `${matches.length} ${matches.length === 1 ? "protocolo" : "protocolos"}`
                  : ""}
              </span>
              {query || drug || setting || specialty || mode ? (
                <button
                  type="button"
                  className="inline-flex min-h-10 items-center text-clinical-primary underline underline-offset-2"
                  onClick={() => {
                    setMode("");
                    setSetting("");
                    setSpecialty("");
                    setQuery("");
                    setDrug("");
                  }}
                >
                  Limpar filtros
                </button>
              ) : null}
            </div>
            <div className="grid max-h-[68vh] gap-1.5 overflow-y-auto pr-1">
              {matches.map((protocol) => {
                const active = selected?.protocolId === protocol.protocolId;
                const favorite = isFavorite(protocol.protocolId);
                return (
                  <div
                    key={protocol.protocolId}
                    className={`relative flex items-start gap-2 rounded-lg border p-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-clinical-primary/40 ${
                      active
                        ? "border-clinical-primary bg-clinical-surface-subtle"
                        : "border-clinical-border bg-clinical-surface hover:border-clinical-border-strong"
                    }`}
                  >
                    <button
                      type="button"
                      className="grid min-w-0 flex-1 cursor-pointer gap-1 text-left focus:outline-none after:absolute after:inset-0 after:rounded-lg after:content-['']"
                      aria-current={active ? "true" : undefined}
                      onClick={() => setSelectedId(protocol.protocolId)}
                    >
                      <span className="text-sm font-medium text-clinical-text">
                        {protocol.name}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-clinical-muted">
                        <span>{protocol.specialties[0]}</span>
                        <span>·</span>
                        <span>{rxSettingLabel(protocol.careSetting)}</span>
                        {protocol.issuanceEligible ? (
                          <span>Validado</span>
                        ) : (
                          <Badge tone="amber">Referência</Badge>
                        )}
                      </span>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="relative z-10 size-10 shrink-0 px-0 lg:size-8"
                      aria-label={
                        favorite
                          ? `Remover ${protocol.name} dos favoritos`
                          : `Favoritar ${protocol.name}`
                      }
                      aria-pressed={favorite}
                      onClick={() => toggleFavorite(protocol.protocolId)}
                    >
                      <Star
                        size={18}
                        className={favorite ? "fill-current text-clinical-warning" : ""}
                      />
                    </Button>
                  </div>
                );
              })}
            </div>
          </Panel>

          {selected ? (
            <ProtocolReader
              key={selected.protocolId}
              protocol={selected}
              favorite={isFavorite(selected.protocolId)}
              onToggleFavorite={() => toggleFavorite(selected.protocolId)}
              onCopy={(text, label) => void copyText(text, label)}
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

function ProtocolReader({
  protocol,
  favorite,
  onToggleFavorite,
  onCopy,
}: {
  protocol: RxProtocol;
  favorite: boolean;
  onToggleFavorite: () => void;
  onCopy: (text: string, label: string) => void;
}) {
  const options = extractProtocolDraftOptions(protocol);
  const { readable, quarantined } = splitProtocolEntries(protocol);
  const isReference = isReferenceProtocol(protocol);

  return (
    <Panel className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-clinical-border pb-3">
        <div className="grid min-w-0 gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-clinical-text">{protocol.name}</h2>
            {protocol.issuanceEligible ? (
              <span className="text-sm text-clinical-muted">Protocolo validado</span>
            ) : (
              <Badge tone="amber">Acervo clínico · Revisão obrigatória</Badge>
            )}
          </div>
          <p className="text-sm text-clinical-muted">{protocol.indications}</p>
          <p className="text-xs text-clinical-muted">
            {[
              `v${protocol.version}`,
              rxSettingLabel(protocol.careSetting),
              ...protocol.specialties,
              rxAuditLabel(protocol),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-pressed={favorite}
            onClick={onToggleFavorite}
          >
            <Star size={14} className={favorite ? "fill-current text-clinical-warning" : ""} />
            {favorite ? "Remover dos favoritos" : "Favoritar"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onCopy(formatRxConductText(protocol), "Resumo do protocolo")}
          >
            <Copy size={14} />
            Copiar resumo
          </Button>
        </div>
      </div>

      {isReference ? (
        <div className="rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-xs text-clinical-warning-ink">
          Protocolo do acervo de referência ({protocol.sourceIds?.join(", ") || "acervo local"}).
          Utilize como apoio à decisão e revise dose, via, função renal, alergias e interações antes
          de prescrever.
        </div>
      ) : null}

      {protocol.redFlags?.length ? (
        <div className="grid gap-1.5 rounded-lg border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={15} aria-hidden="true" />
            Sinais de alerta
          </div>
          {protocol.redFlags.map((flag) => (
            <p key={flag} className="whitespace-pre-wrap">
              {flag}
            </p>
          ))}
        </div>
      ) : null}

      {options.length > 0 ? (
        <div className="grid gap-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            Esquemas estruturados ({options.length})
          </h3>
          <div className="grid gap-2.5">
            {options.map((option) => (
              <article
                key={option.id}
                className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-clinical-text">{option.medicationName}</h4>
                    <p className="text-xs text-clinical-muted">{option.entryTitle}</p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onCopy(formatRxConductText(protocol, option), option.medicationName)
                    }
                  >
                    <Copy size={13} />
                    Copiar
                  </Button>
                </div>
                <p className="text-xs text-clinical-muted">
                  {[
                    option.dosage ? `Dose: ${option.dosage}` : null,
                    option.route ? `Via: ${option.route}` : null,
                    option.frequency,
                    option.duration,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {option.instructions ? (
                  <p className="text-xs text-clinical-text">{option.instructions}</p>
                ) : null}
                {option.caution ? (
                  <p className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-2.5 py-1.5 text-xs text-clinical-warning-ink">
                    {option.caution}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : null}

      {readable.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            Anotações completas do guia ({readable.length})
          </h3>
          <div className="grid gap-2">
            {readable.map((entry) => (
              <details
                key={entry.id}
                className="rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm"
              >
                <summary className="cursor-pointer font-medium text-clinical-text focus-visible:outline-2 focus-visible:outline-clinical-primary">
                  {entry.title}
                </summary>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm text-clinical-text">
                  {entry.text}
                </p>
              </details>
            ))}
          </div>
        </div>
      ) : null}

      {protocol.keywords.length > 0 ? (
        <div className="grid gap-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-clinical-muted">
            Termos que acionam sugestão na consulta
          </h3>
          <p className="text-sm text-clinical-muted">{protocol.keywords.join(", ")}</p>
        </div>
      ) : null}

      {protocol.sourcePages?.length ? (
        <p className="flex items-center gap-1.5 text-xs text-clinical-muted">
          <BookOpen size={13} aria-hidden="true" />
          Páginas do guia: {protocol.sourcePages.map(({ page }) => page).join(", ")}
        </p>
      ) : null}

      {quarantined.length > 0 ? (
        <details className="rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs text-clinical-muted">
          <summary className="cursor-pointer font-medium text-clinical-text">
            Trechos em quarentena ou revisão pendente ({quarantined.length})
          </summary>
          <ul className="mt-2 grid gap-2">
            {quarantined.map((entry) => (
              <li key={entry.id} className="grid gap-0.5">
                <span className="font-medium text-clinical-text">{entry.title}</span>
                <span>{entry.quarantine?.reason ?? "Trecho retido para conferência clínica."}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {protocol.auditItems?.length ? (
        <details className="rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs">
          <summary className="cursor-pointer font-medium text-clinical-text">
            Itens de auditoria ({protocol.auditItems.length})
          </summary>
          <ul className="mt-2 grid gap-2.5 text-clinical-muted">
            {protocol.auditItems.map((item) => (
              <li key={item.id} className="grid gap-0.5">
                <span className="font-medium text-clinical-text">
                  {item.name} · {item.result}
                </span>
                <span>
                  {item.humanApproved ? "Aprovação humana registrada" : "Sem aprovação humana"} ·{" "}
                  {item.guideLocation}
                </span>
                <span>
                  {item.id} · {item.evidenceLocation}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <ClinicalReviewPanel
        key={`${protocol.protocolId}/${protocol.version}`}
        itemKind="rx_protocol"
        itemId={protocol.protocolId}
        currentVersion={protocol.version}
        consultativeOnly={!protocol.issuanceEligible}
        defaultSourceReference={protocol.references[0]}
      />
    </Panel>
  );
}
