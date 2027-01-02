import { RevisionEntries } from "./revision-history";
import { invalidatePatientDirectory } from "../../directory-query";
import {
  assertChartSnapshotCurrent,
  chartEncounterKey,
  resolveChartEncounter,
} from "@pluma/client-runtime/chart-encounter";
import { androidChartConsultations, ChartEncounterForms } from "./chart-encounter";
import type { Consultation } from "@pluma/contracts/consultation";
import {
  formatScoreClinicalReviewSnapshot,
  resolveScoreTraceView,
} from "@pluma/contracts/medcalc/score-trace";
import { formatAge, formatCpf, formatDate, nextReturnStartAt } from "@pluma/shared/patient-display";
import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { RevisionEntityType } from "@pluma/contracts/revision";
import { patientExtendedProfileSchema } from "@pluma/contracts/clinical/workspace-ops";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ScrollView, View, Text } from "react-native";
import type { ScreenProps } from "../../navigation";
import {
  Action,
  ActionRow,
  Avatar,
  Badge,
  Banner,
  Dialog,
  EmptyState,
  FilterChip,
  SwitchRow,
  Field,
  Message,
  Screen,
  Section,
  SelectField,
  TabBar,
} from "../../ui";
import { useTheme } from "../../theme";
import { Skeleton } from "../../skeleton";
import { ConsultationPanel } from "./consultation";
import { PatientDocumentsPanel } from "./documents";
import { ExtendedProfile } from "./extended-profile";
import { PatientExportDialog } from "./exports";
import { PatientDemographics, patientGroupResponseSchema, patientGroupsSchema } from "./directory";
import { CertificatesPanel } from "./certificates-panel";
import { ExamsPanel } from "./exams-panel";
import { PrescriptionsPanel } from "./prescriptions-panel";
import { OverviewPanel, SafetyPanel } from "./overview";
import { InterruptedPrivateDraftNotice } from "./private-form";
import { LabsPanel } from "./labs-panel";
import {
  labAnalyteLabel,
  labCollectionDateLabel,
  labValueLabel,
} from "@pluma/client-runtime/lab-review";
import { AppointmentForm } from "../daybook";
import type { PatientPanelProps } from "./types";

const tabs = [
  ["summary", "Resumo"],
  ["timeline", "Linha do tempo"],
  ["consultation", "Consulta"],
  ["prescriptions", "Receitas"],
  ["exams", "Exames"],
  ["documents", "Documentos"],
  ["certificates", "Atestados"],
  ["revisions", "Revisões"],
  ["registration", "Cadastro"],
] as const;
const profileResponse = Schema.Struct({ profile: patientExtendedProfileSchema });

function ClinicalHistory({
  props,
  consultations,
  inspect,
}: {
  props: PatientPanelProps;
  consultations: Consultation[];
  inspect: (id: string) => void;
}) {
  const { hub, patient, open } = props;
  type Entry = {
    id: string;
    kind: string;
    title: string;
    date: string;
    print?: "prescription" | "examRequest" | "certificate";
    consultation?: boolean;
  };
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [limit, setLimit] = useState(20);
  const other = useQuery({
    queryKey: ["chart", patient.id, "timeline"],
    queryFn: async () => {
      const [prescriptions, exams, certificates, documents, context] = await Promise.all([
        hub.prescriptions.listPrescriptions(patient.id),
        hub.documents.listExamRequests(patient.id),
        hub.documents.listCertificates(patient.id),
        hub.documents.listPatientDocuments(patient.id),
        hub.clinical.getPatientLongitudinalContext(patient.id),
      ]);
      const items: Entry[] = [
        ...prescriptions.prescriptions.map((item): Entry => ({
          id: item.id,
          kind: "Receita",
          title: item.medications.map((med) => med.medicationName).join(", "),
          date: item.createdAt,
          print: "prescription",
        })),
        ...exams.examRequests.map((item): Entry => ({
          id: item.id,
          kind: "Exame",
          title: item.requestedExams.join(", "),
          date: item.createdAt,
          print: "examRequest",
        })),
        ...certificates.medicalCertificates.map((item): Entry => ({
          id: item.id,
          kind: "Atestado",
          title: item.body,
          date: item.createdAt,
          print: "certificate",
        })),
        ...documents.patientDocuments.map((item): Entry => ({
          id: item.id,
          kind: "Documento",
          title: item.title,
          date: item.createdAt,
        })),
        ...context.labs.map((item): Entry => ({
          id: item.id,
          kind: "Laboratório",
          title: `${item.pendingConflict ? "Versão comum anterior (em conflito): " : ""}${labAnalyteLabel(item.analyte)} · ${labValueLabel(item.value, item.unit)}`,
          date: item.measuredAt,
        })),
        ...context.vitals.map((item): Entry => ({
          id: item.id,
          kind: "Sinais vitais",
          title: item.bloodPressure
            ? /mmhg/i.test(item.bloodPressure)
              ? item.bloodPressure
              : `${item.bloodPressure} mmHg`
            : "Medição registrada",
          date: item.takenAt,
        })),
        ...context.acceptedScores.map((item): Entry => {
          const view = resolveScoreTraceView(item);
          const suffix =
            view.kind === "recorded"
              ? `v${view.trace.clinicalVersion} · ${view.trace.variantId} · ${formatScoreClinicalReviewSnapshot(view.trace.clinicalReview)}`
              : "Traço histórico não registrado";
          return {
            id: item.scoreId,
            kind: "Escore aprovado",
            title: `${item.calculatorName}: ${item.scoreDisplay} · ${suffix}`,
            date: item.acceptedAt,
          };
        }),
      ];
      return items;
    },
  });
  const rows: Entry[] = [
    ...consultations.map((item) => ({
      id: item.id,
      kind: "Consulta",
      title: item.title || item.reasonForEncounter || "Atendimento",
      date: item.startedAt,
      consultation: true,
    })),
    ...(other.data ?? []),
  ];
  rows.sort((left, right) => right.date.localeCompare(left.date));
  const filtered = rows.filter(
    (row) =>
      (!kind || row.kind === kind) &&
      `${row.title} ${row.kind}`
        .toLocaleLowerCase("pt-BR")
        .includes(search.trim().toLocaleLowerCase("pt-BR")),
  );
  return (
    <Section title="Linha do tempo">
      <Field
        label="Buscar na linha do tempo"
        value={search}
        onChangeText={(value) => {
          setSearch(value);
          setLimit(20);
        }}
      />
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 8, paddingRight: 4 }}
      >
        {["", ...new Set(rows.map((row) => row.kind))].map((value) => (
          <FilterChip
            key={value}
            label={value || "Todos os registros"}
            active={kind === value}
            onPress={() => {
              setKind(value);
              setLimit(20);
            }}
          />
        ))}
      </ScrollView>
      {other.isPending && <Skeleton format="list" rows={2} />}
      {other.error && (
        <>
          <Message error>{other.error.message}</Message>
          <Action
            label="Tentar novamente"
            secondary
            onPress={() => {
              void other.refetch();
            }}
          />
        </>
      )}
      {filtered.length === 0 && other.isSuccess && (
        <EmptyState
          title="Nenhum registro encontrado"
          action={
            search.trim() || kind ? (
              <Action
                size="sm"
                secondary
                label="Limpar busca e filtro"
                onPress={() => {
                  setSearch("");
                  setKind("");
                  setLimit(20);
                }}
              />
            ) : undefined
          }
        >
          {search.trim() || kind
            ? "Nenhum registro corresponde à busca ou ao filtro atual."
            : "Os registros do paciente aparecerão aqui."}
        </EmptyState>
      )}
      {filtered.slice(0, limit).map((row) => (
        <Section
          key={`${row.kind}:${row.id}`}
          title={row.kind}
          accessibilityLabel={
            row.consultation
              ? "Abrir atendimento: " + row.title
              : row.print
                ? "Prévia de impressão: " + row.title
                : undefined
          }
          onPress={
            row.consultation
              ? () => inspect(row.id)
              : row.print
                ? () => {
                    if (row.print) open({ name: "print", kind: row.print, id: row.id });
                  }
                : undefined
          }
        >
          <Message>{row.title}</Message>
          <Message>{labCollectionDateLabel(row.date)}</Message>
        </Section>
      ))}
      {limit < filtered.length && (
        <Action label="Mostrar mais registros" secondary onPress={() => setLimit(limit + 20)} />
      )}
    </Section>
  );
}

function RevisionsPanel({
  props,
  consultations,
}: {
  props: PatientPanelProps;
  consultations: Consultation[];
}) {
  const { hub, patient } = props;
  type Target = { type: RevisionEntityType; id: string; label: string };
  const [target, setTarget] = useState<Target>({
    type: "patient",
    id: patient.id,
    label: "Cadastro",
  });
  const extra = useQuery({
    queryKey: ["chart", patient.id, "revision-targets"],
    queryFn: async () => {
      const [prescriptions, exams, certificates, safety, labs, vitals] = await Promise.all([
        hub.prescriptions.listPrescriptions(patient.id),
        hub.documents.listExamRequests(patient.id),
        hub.documents.listCertificates(patient.id),
        hub.records.listPatientSafetyEntries(patient.id),
        hub.clinical.listPatientLabs(patient.id),
        hub.records.listVitalSigns(patient.id),
      ]);
      return [
        ...vitals.vitalSigns.map((row): Target => ({
          type: "vitalSigns",
          id: row.id,
          label:
            "Aferição · " +
            new Date(row.takenAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
        })),
        ...prescriptions.prescriptions.map((item): Target => ({
          type: "prescription",
          id: item.id,
          label: `Receita · ${item.medications.map((med) => med.medicationName).join(", ")}`,
        })),
        ...exams.examRequests.map((item): Target => ({
          type: "examRequest",
          id: item.id,
          label: `Exame · ${item.requestedExams.join(", ")}`,
        })),
        ...certificates.medicalCertificates.map((item): Target => ({
          type: "medicalCertificate",
          id: item.id,
          label: `Atestado · ${new Date(item.createdAt).toLocaleDateString("pt-BR")}`,
        })),
        ...safety.entries.map((item): Target => ({
          type: "patientSafetyEntry",
          id: item.id,
          label: item.label,
        })),
        ...labs.map((item): Target => ({
          type: "labResult",
          id: item.id,
          label: labAnalyteLabel(item.analyte),
        })),
      ];
    },
  });
  const [search, setSearch] = useState("");
  const history = useQuery({
    queryKey: ["chart", patient.id, "revisions", target.type, target.id],
    queryFn: () => hub.records.listClinicalRevisions(target.type, target.id),
  });
  const targets: Target[] = [
    { type: "patient", id: patient.id, label: "Cadastro" },
    { type: "clinicalSummary", id: patient.id, label: "Resumo clínico" },
    { type: "patientCarePlan", id: patient.id, label: "Plano longitudinal" },
    ...consultations.map((item): Target => ({
      type: "consultation",
      id: item.id,
      label: item.title || item.consultationDate,
    })),
    ...(extra.data ?? []),
  ];
  return (
    <Section title="Revisões">
      {extra.error && <Message error>{extra.error.message}</Message>}
      <Field label="Buscar registro" value={search} onChangeText={setSearch} />
      {[...new Set(targets.map((item) => item.type))].map((type) => {
        const items = targets.filter(
          (item) =>
            item.type === type &&
            item.label
              .toLocaleLowerCase("pt-BR")
              .includes(search.trim().toLocaleLowerCase("pt-BR")),
        );
        if (!items.length) return null;
        return (
          <Fragment key={type}>
            <Message muted>
              {{
                patient: "Cadastro",
                clinicalSummary: "Resumo clínico",
                consultation: "Atendimentos",
                vitalSigns: "Sinais vitais",
                prescription: "Receitas",
                examRequest: "Exames",
                medicalCertificate: "Atestados",
                patientSafetyEntry: "Segurança clínica",
                labResult: "Resultados laboratoriais",
                encounterDocument: "Documentos do atendimento",
                examOrderItem: "Acompanhamento de exames",
                patientCarePlan: "Plano longitudinal",
              }[type] ?? type}
            </Message>
            {items.map((item) => (
              <Action
                key={`${item.type}:${item.id}`}
                label={item.label}
                secondary={!(item.id === target.id && item.type === target.type)}
                onPress={() => setTarget(item)}
              />
            ))}
          </Fragment>
        );
      })}
      {history.isPending && <Skeleton format="list" rows={2} />}
      {history.error && <Message error>{history.error.message}</Message>}
      {history.data && (
        <RevisionEntries key={target.type + ":" + target.id} revisions={history.data.revisions} />
      )}
    </Section>
  );
}

function RegistrationPanel(props: PatientPanelProps) {
  const { hub, patient, user } = props;
  const canEdit = roleHasPermission(user.role, "patients:write");
  const queries = useQueryClient();
  const groups = useQuery({
    queryKey: ["patient-groups"],
    queryFn: () => hub.request("/api/patient-groups", patientGroupsSchema),
  });
  const profile = useQuery({
    queryKey: ["chart", patient.id, "extended"],
    queryFn: () =>
      hub.request(`/api/patients/${encodeURIComponent(patient.id)}/extended`, profileResponse),
  });
  const assign = useMutation({
    mutationFn: (item: (typeof patientGroupResponseSchema.Type)["group"]) =>
      hub.request(
        `/api/patient-groups/${encodeURIComponent(item.id)}/members`,
        patientGroupResponseSchema,
        {
          method: "POST",
          body: {
            patientIds: [patient.id],
            action: item.patientIds.includes(patient.id) ? "remove" : "add",
          },
        },
      ),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["patient-groups"] });
      await invalidatePatientDirectory(queries);
    },
  });
  return (
    <>
      <Section title="Dados cadastrais">
        <PatientDemographics
          key={patient.updatedAt}
          initial={patient}
          editable={canEdit}
          save={(input) =>
            hub.patients.updatePatient(patient.id, {
              ...input,
              expectedUpdatedAt: patient.updatedAt,
            })
          }
          onSaved={(saved) => {
            queries.setQueryData(["chart", patient.id, "patient"], { patient: saved });
            void invalidatePatientDirectory(queries);
          }}
        />
      </Section>
      <Section title="Grupos">
        {groups.isPending && <Skeleton format="list" rows={2} />}
        {groups.error && <Message error>{groups.error.message}</Message>}
        {groups.isSuccess && groups.data.groups.length === 0 && (
          <Message muted>Nenhum grupo cadastrado.</Message>
        )}
        {groups.data?.groups.map((item) => (
          <SwitchRow
            key={item.id}
            label={item.name}
            value={item.patientIds.includes(patient.id)}
            disabled={!canEdit || assign.isPending}
            onValueChange={() => assign.mutate(item)}
          />
        ))}
        {assign.error && <Message error>{assign.error.message}</Message>}
      </Section>
      {profile.isPending && <Skeleton format="detail" />}
      {profile.error && <Message error>{profile.error.message}</Message>}
      {profile.data && (
        <ExtendedProfile key={patient.id} props={props} profile={profile.data.profile} />
      )}
    </>
  );
}

type ChartProps = ScreenProps & {
  patientId: string;
  encounterId?: string;
  initialTab?: "summary" | "consultation" | "prescriptions";
};

export function PatientChart(props: ChartProps) {
  const epoch = useSyncExternalStore(
    useCallback((notify: () => void) => props.hub.registerPrivateState(notify), [props.hub]),
    props.hub.http.accessEpoch,
    props.hub.http.accessEpoch,
  );
  return (
    <ChartWorkspace
      key={JSON.stringify([props.hub.origin, epoch, props.patientId, props.encounterId])}
      {...props}
      accessEpoch={epoch}
    />
  );
}

function ChartWorkspace({
  patientId,
  encounterId,
  initialTab,
  accessEpoch,
  ...base
}: ChartProps & { accessEpoch: number | null }) {
  const { colors } = useTheme();
  const { hub, user, open } = base;
  const canReadPatients = roleHasPermission(user.role, "patients:read");
  const canRead = roleHasPermission(user.role, "records:read");
  const canWritePatients = roleHasPermission(user.role, "patients:write");
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const [tab, setTab] = useState<(typeof tabs)[number][0]>(
    initialTab ?? (encounterId ? "consultation" : "summary"),
  );
  const queries = useQueryClient();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [selection, setSelection] = useState(encounterId);
  const [moreTabs, setMoreTabs] = useState(false);
  const [headerDialog, setHeaderDialog] = useState<"return" | "safety" | "export">();
  const patientQuery = useQuery({
    queryKey: ["chart", patientId, "patient"],
    enabled: canReadPatients,
    queryFn: () => hub.patients.getPatient(patientId),
  });
  const patient = patientQuery.data?.patient;
  const safety = useQuery({
    queryKey: ["chart", patientId, "safety"],
    enabled: canRead && patient?.id === patientId,
    queryFn: () => hub.records.listPatientSafetyEntries(patientId),
  });
  const summaryQuery = useQuery({
    queryKey: ["chart", patientId, "summary"],
    enabled: canRead && patient?.id === patientId,
    queryFn: () => hub.records.getClinicalSummary(patientId),
  });

  const consultationOptions = androidChartConsultations(hub, patientId, accessEpoch);
  const records = useQuery({
    ...consultationOptions,
    enabled: canRead && patient?.id === patientId,
  });
  if (!canReadPatients || !patient || patient.id !== patientId)
    return (
      <Screen title="Prontuário" hideTitle>
        {!canReadPatients ? (
          <Message error>Acesso indisponível.</Message>
        ) : patientQuery.error ? (
          <>
            <Message error>{patientQuery.error.message}</Message>
            <Action
              label="Tentar novamente"
              onPress={() => {
                void patientQuery.refetch();
              }}
            />
          </>
        ) : (
          <Skeleton format="detail" />
        )}
      </Screen>
    );
  if (!canRead)
    return (
      <Screen title="Cadastro" hideTitle>
        <Section title={patient.fullName}>
          <Message muted>
            Visualização cadastral (acesso clínico restrito ao perfil de atendimento).
          </Message>
        </Section>
        <Section title="Dados cadastrais">
          <PatientDemographics
            key={patient.updatedAt}
            initial={patient}
            editable={canWritePatients}
            canEditNotes={false}
            save={(input) =>
              hub.patients.updatePatient(patient.id, {
                ...input,
                expectedUpdatedAt: patient.updatedAt,
              })
            }
            onSaved={(saved) => {
              queries.setQueryData(["chart", patient.id, "patient"], { patient: saved });
              void invalidatePatientDirectory(queries);
            }}
          />
        </Section>
      </Screen>
    );
  const context = resolveChartEncounter(patientId, accessEpoch, records);
  const contextReady = context.kind !== "unresolved";
  const contextKey = contextReady ? chartEncounterKey(context) : undefined;
  const consultations = contextReady ? (records.data?.consultations ?? []) : [];
  const active = context.kind === "active" ? context.encounter : undefined;
  const assertEncounterCurrent = () =>
    assertChartSnapshotCurrent(
      context,
      patientId,
      mounted.current ? hub.http.accessEpoch() : null,
      queries.getQueryState<Awaited<ReturnType<typeof hub.consultations.listConsultations>>>(
        consultationOptions.queryKey,
      ),
    );

  const selected = selection ? consultations.find((item) => item.id === selection) : active;
  const props = {
    ...base,
    patient,
    encounter: active,
    canWrite,
    ...(contextReady ? { encounterContext: context, assertEncounterCurrent } : {}),
  };
  const inspect = (id: string) => {
    setSelection(id);
    setTab("consultation");
  };
  return (
    <Screen title="Prontuário" hideHeader>
      <Section>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Avatar name={patient.fullName} size={52} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text
              accessibilityRole="header"
              style={{ color: colors.text, fontSize: 21, fontWeight: "700" }}
            >
              {patient.fullName}
            </Text>
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {[
                formatDate(patient.dateOfBirth),
                patient.dateOfBirth && Number.isFinite(formatAge(patient.dateOfBirth))
                  ? `${formatAge(patient.dateOfBirth)} anos`
                  : null,
                patient.documentId ? formatCpf(patient.documentId) : "sem CPF",
                patient.phone || "sem telefone",
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {active && (
              <Badge tone="green" dot>
                Em atendimento
              </Badge>
            )}
          </View>
        </View>
        <ActionRow>
          {canWrite && contextReady ? (
            <Action
              icon="clipboard-list"
              size="sm"
              secondary
              label={active ? "Retomar atendimento" : "Iniciar atendimento"}
              onPress={() => {
                setSelection(active?.id);
                setTab("consultation");
              }}
            />
          ) : null}
          {canWrite ? (
            <Action
              icon="calendar-plus"
              size="sm"
              secondary
              label="Agendar retorno"
              onPress={() => setHeaderDialog("return")}
            />
          ) : null}
          <Action
            icon="printer"
            size="sm"
            label="Imprimir/PDF"
            secondary
            onPress={() => open({ name: "print", kind: "chartSummary", id: patient.id })}
          />
          {canWrite && (
            <Action
              icon="send"
              size="sm"
              secondary
              label="Exportar prontuário"
              onPress={() => setHeaderDialog("export")}
            />
          )}
        </ActionRow>
        {patient.notes ? <Banner tone="warning">{patient.notes}</Banner> : null}
        {/* Faixa de segurança com altura reservada: alergias/alertas não
            empurram abas e conteúdo quando chegam (F-30). */}
        <View style={{ minHeight: 84, gap: 8 }}>
          {safety.isPending ? (
            <Skeleton format="list" rows={1} />
          ) : safety.isError ? (
            <Banner tone="danger">
              Segurança clínica indisponível. Não prescreva até recarregar os alertas.
            </Banner>
          ) : (
            <>
              <ActionRow>
                {(
                  [
                    ["allergy", "Alergias", "red", summaryQuery.data?.clinicalSummary.allergies],
                    ["alert", "Alertas", "amber", undefined],
                    [
                      "problem",
                      "Problemas",
                      "blue",
                      summaryQuery.data?.clinicalSummary.activeProblems,
                    ],
                    [
                      "medication",
                      "Medicamentos",
                      "green",
                      summaryQuery.data?.clinicalSummary.currentMedications,
                    ],
                  ] as const
                ).map(([category, label, tone, summaryFallback]) => {
                  const entries = safety.data.entries.filter(
                    (entry) =>
                      entry.patientId === patientId &&
                      entry.status === "active" &&
                      entry.category === category,
                  );
                  const emptyText = summaryFallback?.trim()
                    ? "ver resumo (sem item estruturado)"
                    : "sem registro";
                  const text = `${label}: ${
                    entries.length ? entries.map((entry) => entry.label).join(", ") : emptyText
                  }`;
                  return entries.length && (category === "allergy" || category === "alert") ? (
                    <Badge key={category} tone={tone}>
                      {text}
                    </Badge>
                  ) : (
                    <Text
                      key={category}
                      style={{
                        color: entries.length ? colors.text : colors.muted,
                        fontSize: 13,
                        fontWeight: entries.length ? "600" : "400",
                      }}
                    >
                      {text}
                    </Text>
                  );
                })}
              </ActionRow>
              {canWrite ? (
                <Action
                  icon="triangle-alert"
                  size="sm"
                  variant="ghost"
                  label="Adicionar alergia ou alerta"
                  onPress={() => setHeaderDialog("safety")}
                />
              ) : null}
            </>
          )}
        </View>
      </Section>
      {headerDialog === "return" && canWrite ? (
        <Dialog
          title="Agendar retorno"
          subtitle={patient.fullName}
          onClose={() => setHeaderDialog(undefined)}
        >
          <AppointmentForm
            hub={hub}
            user={user}
            returnPatient={patient}
            initialStart={{ day: localCalendarDay(nextReturnStartAt()), time: "09:00" }}
            close={() => setHeaderDialog(undefined)}
          />
        </Dialog>
      ) : null}
      {headerDialog === "export" && canWrite && (
        <PatientExportDialog hub={hub} patient={patient} close={() => setHeaderDialog(undefined)} />
      )}
      {headerDialog === "safety" && canWrite && safety.isSuccess ? (
        <Dialog
          title="Adicionar alergia ou alerta"
          subtitle={patient.fullName}
          onClose={() => setHeaderDialog(undefined)}
        >
          <SafetyPanel {...props} startCreating onSaved={() => setHeaderDialog(undefined)} />
        </Dialog>
      ) : null}
      <TabBar
        label="Seções do prontuário"
        tabs={tabs
          .filter(
            ([id]) =>
              moreTabs ||
              ["summary", "consultation", "prescriptions", "exams", "documents"].includes(id) ||
              id === tab,
          )
          .map(([id, label]) => ({ id, label }))}
        value={tab}
        onChange={setTab}
      />
      <Action
        label={moreTabs ? "Recolher seções" : "Mais seções"}
        secondary
        onPress={() => setMoreTabs(!moreTabs)}
      />
      <InterruptedPrivateDraftNotice props={props} />
      {!contextReady &&
        (context.reason === "loading" || (context.reason === "stale" && records.isFetching) ? (
          <Skeleton format="detail" />
        ) : (
          <>
            <Message error>Não foi possível confirmar o atendimento deste paciente.</Message>
            <Action
              label="Recarregar atendimentos"
              secondary
              onPress={() => {
                void records.refetch();
              }}
            />
          </>
        ))}
      {tab === "summary" && contextReady && (
        <OverviewPanel
          key={contextKey}
          {...props}
          consultations={consultations}
          onOpenExams={() => setTab("exams")}
        />
      )}
      {tab === "timeline" && contextReady && (
        <ClinicalHistory props={props} consultations={consultations} inspect={inspect} />
      )}
      {tab === "consultation" && contextReady && (
        <>
          {consultations.length > 1 && (
            <SelectField
              label="Atendimento"
              value={selected?.id ?? ""}
              onChange={inspect}
              options={consultations.map(
                (item) => [item.id, item.title || item.consultationDate] as const,
              )}
            />
          )}
          {selection && !selected ? (
            <Message error>O atendimento não pertence a este prontuário ou foi arquivado.</Message>
          ) : (
            <ConsultationPanel
              key={selected?.id ?? "new"}
              props={props}
              selected={selected}
              select={setSelection}
            />
          )}
        </>
      )}
      <ChartEncounterForms context={context}>
        {() => (
          <>
            {tab === "prescriptions" && <PrescriptionsPanel {...props} canWrite={canWrite} />}
            {tab === "exams" && (
              <>
                <ExamsPanel {...props} canWrite={canWrite} />
                <LabsPanel {...props} consultations={consultations} />
              </>
            )}
            {tab === "certificates" && <CertificatesPanel {...props} canWrite={canWrite} />}
            {tab === "documents" && <PatientDocumentsPanel {...props} />}
          </>
        )}
      </ChartEncounterForms>
      {tab === "revisions" && contextReady && (
        <RevisionsPanel props={props} consultations={consultations} />
      )}
      {tab === "registration" && <RegistrationPanel {...props} />}
    </Screen>
  );
}
