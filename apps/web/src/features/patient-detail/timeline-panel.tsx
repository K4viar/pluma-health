import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import {
  formatScoreClinicalReviewSnapshot,
  formatScoreUnitLabel,
  resolveScoreTraceView,
} from "@pluma/contracts/medcalc/score-trace";
import { labAnalyteLabel, labValueLabel } from "@pluma/client-runtime/lab-review";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import type {
  listCertificates,
  listConsultations,
  listExamRequests,
  listPatientDocuments,
  listPrescriptions,
} from "../../lib/api";
import {
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import { certificateLabel, formatDate, formatDateTime } from "./helpers";

export function TimelinePanel({
  patientId,
  consultations,
  prescriptions,
  examRequests,
  patientDocuments,
  certificates,
  labs,
  acceptedScores,
}: {
  patientId: string;
  consultations: Awaited<ReturnType<typeof listConsultations>>["consultations"];
  prescriptions: Awaited<ReturnType<typeof listPrescriptions>>["prescriptions"];
  examRequests: Awaited<ReturnType<typeof listExamRequests>>["examRequests"];
  patientDocuments: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"];
  labs: PatientLongitudinalContext["labs"];
  acceptedScores: PatientLongitudinalContext["acceptedScores"];
  certificates: Awaited<ReturnType<typeof listCertificates>>["medicalCertificates"];
}) {
  const navigate = useNavigate();
  const [typeFilter, setTypeFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const items: Array<{
    id: string;
    date: string;
    title: string;
    type: string;
    searchText: string;
    body: ReactNode;
    action?: ReactNode;
    encounterId?: string;
  }> = [
    ...consultations.map((item) => ({
      id: item.id,
      date: item.consultationDate,
      title: item.title || "Atendimento",
      type: "Consulta",
      encounterId: item.id,
      action: (
        <Link
          to="/patients/$patientId"
          params={{ patientId }}
          search={{ tab: "consulta", encounterId: item.id }}
          className="text-xs font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-primary"
        >
          Abrir atendimento
        </Link>
      ),
      searchText: `${item.title} ${item.reasonForEncounter} ${item.assessment} ${item.plan}`,
      body: (
        <div
          className="clinical-content text-sm text-clinical-text"
          dangerouslySetInnerHTML={{ __html: item.renderedHtml }}
        />
      ),
    })),
    ...prescriptions.map((item) => ({
      id: item.id,
      date: item.createdAt,
      title: item.medications.map((med) => med.medicationName).join(", "),
      type: "Receita",
      searchText: `${item.medications.map((med) => med.medicationName).join(" ")} ${item.notes}`,
      body: <p>{item.notes}</p>,
    })),
    ...examRequests.map((item) => ({
      id: item.id,
      date: item.createdAt,
      title: item.requestedExams.join(", "),
      type: "Exames",
      searchText: `${item.requestedExams.join(" ")} ${item.clinicalIndication} ${item.notes}`,
      body: <p>{item.clinicalIndication}</p>,
    })),
    ...patientDocuments.map((item) => ({
      id: item.id,
      date: item.createdAt,
      title: item.title,
      type: "Documento",
      searchText: `${item.title} ${item.fileName} ${item.resultText} ${item.notes}`,
      body: <p>{item.resultText || item.fileName}</p>,
    })),
    ...labs.map((item) => ({
      id: item.id,
      date: item.measuredAt,
      title: labAnalyteLabel(item.analyte),
      type: "Exame laboratorial",
      searchText: `${labAnalyteLabel(item.analyte)} ${labValueLabel(item.value, item.unit)}`,
      body: (
        <p>
          {item.pendingConflict ? "Versão comum anterior (correções divergentes): " : ""}
          {labValueLabel(item.value, item.unit)}
        </p>
      ),
    })),
    ...acceptedScores.map((item) => {
      const view = resolveScoreTraceView(item);
      return {
        id: item.scoreId,
        date: item.acceptedAt,
        title: item.calculatorName,
        type: "Escore clínico",
        searchText: `${item.calculatorName} ${item.scoreDisplay} ${item.category}${view.kind === "recorded" ? ` ${view.trace.variantId}` : ""}`,
        body: (
          <div className="space-y-1">
            <p>
              {item.scoreDisplay} · {item.category}
            </p>
            <p className="text-xs text-clinical-muted">
              {view.kind === "recorded"
                ? `Variante ${view.trace.variantId} · v${view.trace.clinicalVersion} (motor v${view.trace.engineVersion}) · ${formatScoreUnitLabel(view.trace.result.unit)} · ${formatScoreClinicalReviewSnapshot(view.trace.clinicalReview)}`
                : "Traço histórico não registrado · aprovação clínica à época não registrada"}
            </p>
          </div>
        ),
      };
    }),
    ...certificates.map((item) => ({
      id: item.id,
      date: item.createdAt,
      title: certificateLabel(item.certificateType),
      type: "Atestado",
      searchText: `${certificateLabel(item.certificateType)} ${item.body}`,
      body: <p>{item.body}</p>,
    })),
  ];
  items.sort((a, b) => timelineTimestamp(b.date) - timelineTimestamp(a.date));
  const normalizedSearch = normalizeSearch(search);
  const filteredItems = items.filter(
    (item) =>
      (typeFilter === "all" || item.type === typeFilter) &&
      (!normalizedSearch || normalizeSearch(item.searchText).includes(normalizedSearch)),
  );
  const visibleItems = filteredItems.slice(0, visibleLimit);

  return (
    <Panel>
      <SectionHeader title="Linha do tempo" />
      <div className="mb-4 grid gap-3 sm:grid-cols-[12rem_1fr]">
        <Field label="Tipo de registro">
          <Select
            value={typeFilter}
            onChange={(event) => {
              setTypeFilter(event.target.value);
              setVisibleLimit(20);
            }}
          >
            <option value="all">Todos</option>
            <option value="Consulta">Consultas</option>
            <option value="Receita">Receitas</option>
            <option value="Exames">Exames</option>
            <option value="Exame laboratorial">Exames laboratoriais</option>
            <option value="Escore clínico">Escores clínicos</option>
            <option value="Documento">Documentos</option>
            <option value="Atestado">Atestados</option>
          </Select>
        </Field>
        <Field label="Buscar na linha do tempo">
          <Input
            value={search}
            placeholder="Título, medicamento, exame ou conteúdo"
            onChange={(event) => {
              setSearch(event.target.value);
              setVisibleLimit(20);
            }}
          />
        </Field>
      </div>
      {typeFilter !== "all" || search.trim() ? (
        <Button
          size="sm"
          variant="ghost"
          className="mb-2"
          onClick={() => {
            setTypeFilter("all");
            setSearch("");
            setVisibleLimit(20);
          }}
        >
          Limpar filtros
        </Button>
      ) : null}
      {visibleItems.length > 0 ? (
        <div className="grid gap-3">
          <p className="text-xs text-clinical-muted">
            Mostrando {visibleItems.length} de {filteredItems.length} registro(s)
          </p>
          {visibleItems.map((item) => {
            const encounterId = item.encounterId;
            return (
              <ClickableItem
                as="article"
                key={`${item.type}-${item.id}`}
                className="rounded-md border border-clinical-border bg-clinical-surface p-3"
                onActivate={
                  encounterId
                    ? () =>
                        void navigate({
                          to: "/patients/$patientId",
                          params: { patientId },
                          search: { tab: "consulta", encounterId },
                        })
                    : undefined
                }
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-clinical-muted">{item.type}</span>
                    <h3 className="min-w-0 break-words text-sm font-semibold text-clinical-text [overflow-wrap:anywhere]">
                      {item.title}
                    </h3>
                  </div>
                  <time className="text-xs tabular-nums text-clinical-muted" dateTime={item.date}>
                    {item.date.length === 10 ? formatDate(item.date) : formatDateTime(item.date)}
                  </time>
                </div>
                <div className="mt-2 break-words text-sm text-clinical-text [overflow-wrap:anywhere]">
                  {item.body}
                </div>
                {item.action ? <div className="mt-2">{item.action}</div> : null}
              </ClickableItem>
            );
          })}
          {visibleItems.length < filteredItems.length ? (
            <Button variant="secondary" onClick={() => setVisibleLimit(visibleLimit + 20)}>
              Mostrar mais registros
            </Button>
          ) : null}
        </div>
      ) : (
        <EmptyState>
          {items.length > 0
            ? "Nenhum registro corresponde aos filtros."
            : "Nenhum registro clínico ainda."}
        </EmptyState>
      )}
    </Panel>
  );
}

function timelineTimestamp(date: string): number {
  return Date.parse(date.length === 10 ? `${date}T00:00:00` : date);
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR");
}
