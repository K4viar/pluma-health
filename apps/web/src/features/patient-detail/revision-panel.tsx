import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import type { RevisionEntityType } from "@pluma/contracts/revision";
import type {
  listCertificates,
  listConsultations,
  listExamRequests,
  listPrescriptions,
} from "../../lib/api";
import { useState } from "react";
import { Button, Field, Input, Panel, Select, SectionHeader } from "../../components/ui/primitives";
import { certificateLabel, safetyCategoryLabel } from "./helpers";
import { labAnalyteLabel, labValueLabel } from "@pluma/client-runtime/lab-review";
import { RevisionHistory } from "./revision-history";

const revisionGroupLabels: Partial<Record<RevisionEntityType, string>> = {
  patient: "Cadastro",
  clinicalSummary: "Resumo clínico",
  consultation: "Atendimentos",
  prescription: "Receitas",
  examRequest: "Solicitações de exames",
  medicalCertificate: "Atestados",
  patientCarePlan: "Metas e intervenções",
  patientSafetyEntry: "Segurança clínica",
  labResult: "Resultados laboratoriais",
  vitalSigns: "Sinais vitais",
};

const noVitals: PatientLongitudinalContext["vitals"] = [];
const noLabs: PatientLongitudinalContext["labs"] = [];

const recordKey = (option: { entityType: RevisionEntityType; entityId: string }) =>
  `${option.entityType}:${option.entityId}`;

export function PatientRevisionPanel({
  patientId,
  consultations,
  prescriptions,
  examRequests,
  certificates,
  safetyEntries,
  labs = noLabs,
  vitals = noVitals,
  initialRecord,
}: {
  patientId: string;
  consultations: Awaited<ReturnType<typeof listConsultations>>["consultations"];
  prescriptions: Awaited<ReturnType<typeof listPrescriptions>>["prescriptions"];
  examRequests: Awaited<ReturnType<typeof listExamRequests>>["examRequests"];
  certificates: Awaited<ReturnType<typeof listCertificates>>["medicalCertificates"];
  safetyEntries: PatientSafetyEntry[];
  vitals?: PatientLongitudinalContext["vitals"];
  labs?: PatientLongitudinalContext["labs"];
  initialRecord?: string | undefined;
}) {
  const summaryOption = {
    entityType: "clinicalSummary" as const,
    entityId: patientId,
    label: "Resumo clínico",
  };
  const patientOption = {
    entityType: "patient" as const,
    entityId: patientId,
    label: "Cadastro e identidade",
  };
  const options: Array<{ entityType: RevisionEntityType; entityId: string; label: string }> = [
    patientOption,
    summaryOption,
    { entityType: "patientCarePlan", entityId: patientId, label: "Plano longitudinal" },
    ...vitals.map((row) => ({
      entityType: "vitalSigns" as const,
      entityId: row.id,
      label:
        "Aferição: " +
        new Date(row.takenAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    })),
    ...consultations.map((item) => ({
      entityType: "consultation" as const,
      entityId: item.id,
      label: `Consulta: ${item.title}`,
    })),
    ...prescriptions.map((item) => ({
      entityType: "prescription" as const,
      entityId: item.id,
      label: `Receita: ${item.medications.map((med) => med.medicationName).join(", ")}`,
    })),
    ...examRequests.map((item) => ({
      entityType: "examRequest" as const,
      entityId: item.id,
      label: `Exames: ${item.requestedExams.join(", ")}`,
    })),
    ...certificates.map((item) => ({
      entityType: "medicalCertificate" as const,
      entityId: item.id,
      label: `Atestado: ${certificateLabel(item.certificateType)}`,
    })),
    ...safetyEntries.map((item) => ({
      entityType: "patientSafetyEntry" as const,
      entityId: item.id,
      label: `${safetyCategoryLabel(item.category)}: ${item.label}`,
    })),
    ...labs.map((item) => ({
      entityType: "labResult" as const,
      entityId: item.id,
      label: `Exame laboratorial: ${labAnalyteLabel(item.analyte)} (${labValueLabel(item.value, item.unit)})`,
    })),
  ];
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(initialRecord ?? recordKey(summaryOption));
  const active = options.find((option) => recordKey(option) === selected) ?? summaryOption;

  const normalized = search
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
  const matching = options.filter((option) =>
    option.label
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLocaleLowerCase("pt-BR")
      .includes(normalized),
  );
  const filtered = matching.includes(active) ? matching : [active, ...matching];
  const groups = [...new Set(filtered.map((option) => option.entityType))];
  return (
    <Panel>
      <SectionHeader
        title="Revisões clínicas"
        description="Histórico completo de alterações registradas neste prontuário."
      />
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Field label="Buscar registro">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Ex.: creatinina, consulta, receita"
          />
        </Field>
        <Field label="Registro">
          <Select
            value={`${active.entityType}:${active.entityId}`}
            onChange={(event) => {
              const [entityType, entityId] = event.target.value.split(":");
              const option = options.find(
                (item) => item.entityType === entityType && item.entityId === entityId,
              );
              if (option) {
                setSelected(recordKey(option));
              }
            }}
          >
            {groups.map((group) => (
              <optgroup key={group} label={revisionGroupLabels[group] ?? "Outros registros"}>
                {filtered
                  .filter((option) => option.entityType === group)
                  .map((option) => (
                    <option key={recordKey(option)} value={recordKey(option)}>
                      {option.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>
      </div>
      {normalized ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-xs text-clinical-muted">
            {matching.length
              ? matching.length + " registros encontrados"
              : "Nenhum registro corresponde à busca. O registro selecionado permanece visível."}
          </p>
          <Button size="sm" variant="ghost" onClick={() => setSearch("")}>
            Limpar busca
          </Button>
        </div>
      ) : null}
      <RevisionHistory
        entityType={active.entityType}
        entityId={active.entityId}
        title="Histórico do registro selecionado"
      />
    </Panel>
  );
}
