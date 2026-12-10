import { clinicalReviewFields, clinicalReviewOptions } from "@medsuite/client-runtime/rx-library";
import {
  consultationAiPreferenceOptions,
  consultationAllowsAi,
  type Consultation,
  type ConsultationAiPreference,
  type EncounterDraft,
  type RichTextContent,
  type UpdateConsultationInput,
} from "@medsuite/contracts/consultation";
import {
  encounterDocumentKindSchema,
  encounterDocumentSchema,
} from "@medsuite/contracts/clinical/encounter-documents";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { ScrollView, Share, View } from "react-native";
import { useClinicalAlert } from "../../clinical-alert";
import {
  encounterFields,
  encounterForm,
  reconcileEncounter,
  saveReviewedEncounter,
} from "./encounter-note";
import { richTextToPlainText } from "@medsuite/shared/rich-text";
import { Action, ActionRow, Badge, Field, Message, Section, SelectField, TabBar } from "../../ui";
import { SharedNote, useEncounterLink } from "./capture";
import { EncounterProposals } from "./encounter-proposals";
import { RemoteMicSyncCard, useReportAndroidActiveEncounter } from "./remote-mic-bar";
import type { PatientPanelProps } from "./types";

function EncounterEditor({
  props,
  encounter,
  draft,
  section,
}: {
  props: PatientPanelProps;
  encounter: Consultation;
  draft: EncounterDraft | null;
  section: "editor" | "proposals" | "documents";
}) {
  const { hub, patient, open, canWrite } = props;
  const queries = useQueryClient();
  const [revision, setRevision] = useState(draft?.revision ?? null);
  const alert = useClinicalAlert();
  const [baseline, setBaseline] = useState<Consultation | null>(draft ? null : encounter);
  const [form, setForm] = useState(() => encounterForm(draft ?? encounter));
  const needsReview = baseline?.updatedAt !== encounter.updatedAt;
  const link = useEncounterLink(hub, encounter.id, canWrite);
  useReportAndroidActiveEncounter(hub, encounter.id, link.client?.doc.clientID ?? null, canWrite);
  const protect = useMutation({
    mutationFn: () =>
      hub.consultations.saveEncounterDraft(encounter.id, {
        ...form,
        richTextContentJson: draft?.richTextContentJson ?? encounter.richTextContentJson,
        expectedRevision: revision,
      }),
    onSuccess: ({ draft: saved }) => {
      setRevision(saved?.revision ?? null);
      queries.setQueryData(["chart", patient.id, "draft", encounter.id], { draft: saved });
    },
  });
  function acceptSaved(saved: Consultation) {
    setBaseline(saved);
    setRevision(null);
    queries.setQueryData(["chart", patient.id, "draft", encounter.id], { draft: null });
  }
  const discard = useMutation({
    mutationFn: () => hub.consultations.deleteEncounterDraft(encounter.id, revision),
    onSuccess: () => {
      setForm(encounterForm(encounter));
      acceptSaved(encounter);
    },
  });
  const save = useMutation({
    mutationFn: (complete: boolean) => {
      if (!baseline || needsReview)
        throw new Error("Revise os campos da versão atual antes de salvar.");
      const { client } = link;
      if (!client) throw new Error("Aguarde a sincronização da evolução.");
      return saveReviewedEncounter(hub, client, baseline, form, complete, acceptSaved, revision);
    },
    onSettled: async () => {
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] });
      await queries.invalidateQueries({ queryKey: ["encounters"] });
    },
  });
  const busy = save.isPending || protect.isPending || discard.isPending;
  const editable = canWrite && !busy;
  const connected = link.connection === "connected";
  const [aiNote, setAiNote] = useState<string | null>(null);
  const preference = useMutation({
    mutationFn: (input: Pick<UpdateConsultationInput, "aiPreference" | "aiDecisionSupportNote">) =>
      hub.consultations.updateConsultation(encounter.id, {
        ...input,
        expectedUpdatedAt: encounter.updatedAt,
      }),
    onSuccess: async ({ consultation }) => {
      setBaseline((current) =>
        current?.updatedAt === encounter.updatedAt ? consultation : current,
      );
      setAiNote(null);
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] });
      await queries.invalidateQueries({ queryKey: ["encounters"] });
    },
  });
  const aiAllowed =
    consultationAllowsAi(encounter.aiPreference) &&
    (!preference.isPending || consultationAllowsAi(preference.variables?.aiPreference));
  const aiOptions = [["", "Escolha não registrada"], ...consultationAiPreferenceOptions] as const;
  function chooseAi(value: "" | ConsultationAiPreference) {
    if (value !== "") preference.mutate({ aiPreference: value });
  }
  return (
    <>
      {section === "proposals" &&
        (!aiAllowed ? (
          <Message>Atendimento sem IA. Continue na evolução ou nos documentos.</Message>
        ) : !canWrite ? (
          <Message>Propostas de IA exigem permissão de escrita clínica.</Message>
        ) : !connected || !link.client ? (
          <Message>Aguarde a sincronização da evolução para revisar as propostas.</Message>
        ) : (
          <EncounterProposals
            key={encounter.id}
            props={props}
            encounterId={encounter.id}
            client={link.client}
            manualSections={{
              motivo: form.reasonForEncounter,
              avaliação: form.assessment,
              conduta: form.plan,
            }}
            recording={link.recording}
            editable={editable}
          />
        ))}
      <View style={{ display: section === "editor" ? "flex" : "none" }}>
        <Section title="Atendimento em andamento">
          <Section title="Uso de IA">
            <Message>
              Explique o apoio de IA ao paciente. A recusa não impede o atendimento manual.
            </Message>
            {canWrite ? (
              <SelectField
                label="Escolha sobre IA neste atendimento"
                options={aiOptions}
                value={encounter.aiPreference ?? ""}
                disabled={!editable || preference.isPending}
                onChange={chooseAi}
              />
            ) : (
              <Message>
                {aiOptions.find(([value]) => value === (encounter.aiPreference ?? ""))?.[1]}
              </Message>
            )}
            {link.recording && (
              <Message>Ao desativar a IA, a captura em andamento será interrompida.</Message>
            )}
            {(encounter.aiPreference === "informed" || encounter.aiDecisionSupportNote) &&
              (canWrite ? (
                <>
                  <Field
                    label="Como a IA apoiou a decisão médica"
                    value={aiNote ?? encounter.aiDecisionSupportNote ?? ""}
                    onChangeText={setAiNote}
                    multiline
                    maxLength={1000}
                    editable={editable && !preference.isPending}
                  />
                  <Action
                    label="Registrar apoio da IA"
                    secondary
                    disabled={!editable || preference.isPending || aiNote === null}
                    onPress={() => preference.mutate({ aiDecisionSupportNote: aiNote ?? "" })}
                  />
                </>
              ) : (
                <Message>{encounter.aiDecisionSupportNote}</Message>
              ))}
            {preference.error && <Message error>{preference.error.message}</Message>}
          </Section>
          {encounterFields.map(([key, label]) => (
            <Field
              key={key}
              label={label}
              value={form[key]}
              multiline={key !== "title" && key !== "consultationDate"}
              editable={editable}
              onChangeText={(value) =>
                setForm({
                  ...form,
                  [key]: value,
                  ...(key === "consultationDate" &&
                    value !== form.consultationDate && { clinicalReview: {} }),
                })
              }
            />
          ))}
          {canWrite && needsReview && (
            <Section title="Revisar versão atual">
              <Message>Confira os valores registrados com seu rascunho antes de salvar.</Message>
              {encounterFields
                .filter(([key]) => form[key] !== encounter[key])
                .map(([key, label]) => (
                  <Message
                    key={key}
                  >{`${label} no prontuário: ${encounter[key] || "(em branco)"}`}</Message>
                ))}
              {clinicalReviewFields
                .filter(([key]) => form.clinicalReview[key] !== encounter.clinicalReview?.[key])
                .map(([key, label]) => (
                  <Message
                    key={key}
                  >{`${label} no prontuário: ${clinicalReviewOptions.find(([value]) => value === (encounter.clinicalReview?.[key] ?? "unknown"))?.[1]}`}</Message>
                ))}
              <Action
                label="Manter minhas edições e incorporar os demais campos"
                disabled={!editable}
                onPress={() => {
                  setForm(reconcileEncounter(form, baseline, encounter));
                  setBaseline(encounter);
                }}
              />
              <Action
                label="Usar campos do prontuário"
                secondary
                disabled={!editable}
                onPress={() => {
                  setForm(encounterForm(encounter));
                  setBaseline(encounter);
                }}
              />
            </Section>
          )}
          {clinicalReviewFields.map(([key, label]) => (
            <SelectField
              key={key}
              label={label}
              options={clinicalReviewOptions}
              value={form.clinicalReview[key] ?? "unknown"}
              disabled={!editable}
              onChange={(value) =>
                setForm((current) => ({
                  ...current,
                  clinicalReview: { ...current.clinicalReview, [key]: value },
                }))
              }
            />
          ))}
          {link.error && <Message error>{link.error}</Message>}
          {canWrite && (
            <>
              {aiAllowed && (
                <>
                  <RemoteMicSyncCard link={link} />
                  <Action
                    label="Abrir captura de áudio"
                    disabled={!editable}
                    onPress={() =>
                      open({ name: "capture", patientId: patient.id, encounterId: encounter.id })
                    }
                  />
                </>
              )}
              <Action
                label="Proteger rascunho pessoal"
                secondary
                disabled={!editable}
                onPress={() => protect.mutate()}
              />
              {revision !== null && (
                <Action
                  label="Descartar rascunho pessoal"
                  secondary
                  disabled={!editable}
                  onPress={() => {
                    alert("Descartar rascunho?", "A evolução compartilhada será preservada.", [
                      { text: "Cancelar", style: "cancel" },
                      { text: "Descartar", style: "destructive", onPress: () => discard.mutate() },
                    ]);
                  }}
                />
              )}
              <Action
                label="Salvar atendimento"
                disabled={!editable || !connected || needsReview}
                onPress={() => save.mutate(false)}
              />
              <Action
                label="Revisar e concluir"
                secondary
                disabled={
                  !editable ||
                  !connected ||
                  needsReview ||
                  link.recording ||
                  ![form.reasonForEncounter, form.assessment, form.plan].every((v) => v.trim())
                }
                onPress={() =>
                  alert(
                    "Concluir atendimento?",
                    `${patient.fullName}\n${form.reasonForEncounter}\n${form.assessment}\n${form.plan}`,
                    [
                      { text: "Voltar", style: "cancel" },
                      { text: "Confirmar conclusão", onPress: () => save.mutate(true) },
                    ],
                  )
                }
              />
              {(
                [
                  ["save", save.error],
                  ["protect", protect.error],
                  ["discard", discard.error],
                ] as const
              ).map(
                ([key, failure]) =>
                  failure && (
                    <Message key={key} error>
                      {failure.message}
                    </Message>
                  ),
              )}
            </>
          )}
        </Section>
        {link.client && connected ? (
          <SharedNote client={link.client} editable={editable} manual={!aiAllowed} />
        ) : (
          <Section title="Evolução">
            <Message>
              {richTextToPlainText(encounter.richTextContentJson) || "Sem evolução registrada."}
            </Message>
          </Section>
        )}
      </View>
    </>
  );
}

const documentList = Schema.Struct({ documents: Schema.Array(encounterDocumentSchema) });
const documentResponse = Schema.Struct({ document: encounterDocumentSchema });
const documentKinds = [
  ["anamnesis", "Anamnese"],
  ["evolution", "Evolução"],
  ["certificate", "Atestado"],
  ["referral", "Encaminhamento"],
  ["report", "Relatório"],
  ["guidance", "Orientações"],
  ["blank", "Em branco"],
  ["custom", "Personalizado"],
] as const;
function EncounterDocuments({
  props,
  encounter,
}: {
  props: PatientPanelProps;
  encounter: Consultation;
}) {
  const { hub, patient, canWrite } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "encounter-documents", encounter.id];
  const path = `/api/encounters/${encodeURIComponent(encounter.id)}/documents`;
  const list = useQuery({ queryKey: key, queryFn: () => hub.request(path, documentList) });
  const writable = canWrite && encounter.status === "in_progress";
  const [editing, setEditing] = useState<typeof encounterDocumentSchema.Type | null>();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<typeof encounterDocumentKindSchema.Type>("custom");
  const [requestId, setRequestId] = useState("");
  const begin = (item: typeof encounterDocumentSchema.Type | null) => {
    setEditing(item);
    setTitle(item?.title ?? "");
    setKind(item?.kind ?? "custom");
    setText("");
    setRequestId(hub.newRequestId());
  };
  const save = useMutation({
    mutationFn: () => {
      const previous = editing?.contentJson;
      const contentJson: RichTextContent = {
        type: "doc",
        content: [
          ...(previous?.content ?? []),
          ...text
            .split("\n")
            .filter((line) => line.trim())
            .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })),
        ],
      };
      return editing
        ? hub.request(`${path}/${encodeURIComponent(editing.id)}`, documentResponse, {
            method: "PATCH",
            body: { title: title.trim(), kind, contentJson, expectedUpdatedAt: editing.updatedAt },
          })
        : hub.request(path, documentResponse, {
            method: "POST",
            body: { requestId, title: title.trim(), kind, contentJson, templateId: null },
          });
    },
    onSuccess: async () => {
      setEditing(undefined);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <Section title="Documentos do atendimento">
      {list.error && <Message error>{list.error.message}</Message>}
      {list.data?.documents.map((item) => (
        <Section key={item.id} title={item.title}>
          <Message>{richTextToPlainText(item.contentJson)}</Message>
          {writable && editing === undefined && (
            <Action label="Editar documento" secondary onPress={() => begin(item)} />
          )}
        </Section>
      ))}
      {writable && editing === undefined && (
        <Action label="Novo documento" onPress={() => begin(null)} />
      )}
      {writable && editing !== undefined && (
        <>
          <Field
            label="Título do documento"
            value={title}
            onChangeText={setTitle}
            editable={!save.isPending}
            maxLength={200}
          />
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {documentKinds.map(([value, label]) => (
              <Action
                key={value}
                label={label}
                secondary={kind !== value}
                disabled={save.isPending}
                onPress={() => setKind(value)}
              />
            ))}
          </ScrollView>
          <Field
            label={editing ? "Acrescentar ao documento" : "Texto do documento"}
            value={text}
            onChangeText={setText}
            editable={!save.isPending}
            multiline
          />
          <Action
            label="Salvar documento"
            disabled={save.isPending || !title.trim()}
            onPress={() => save.mutate()}
          />
          <Action
            label="Cancelar"
            secondary
            disabled={save.isPending}
            onPress={() => setEditing(undefined)}
          />
          {save.error && <Message error>{save.error.message}</Message>}
        </>
      )}
    </Section>
  );
}

export function ConsultationPanel({
  props,
  selected,
  select,
}: {
  props: PatientPanelProps;
  selected: Consultation | undefined;
  select: (id: string) => void;
}) {
  const { hub, patient, canWrite, encounter } = props;
  const queries = useQueryClient();
  const [reason, setReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const scope = `${selected?.id ?? ""}:${selected?.status ?? ""}`;
  const defaultSection = selected?.status === "completed" ? "summary" : "editor";
  const [sectionSelection, setSectionSelection] = useState<{
    scope: string;
    tab: "editor" | "proposals" | "documents" | "summary";
  }>({ scope, tab: defaultSection });
  const section = sectionSelection.scope === scope ? sectionSelection.tab : defaultSection;
  const selectSection = (tab: "editor" | "proposals" | "documents" | "summary") =>
    setSectionSelection({ scope, tab });
  const draft = useQuery({
    queryKey: ["chart", patient.id, "draft", selected?.id],
    enabled: canWrite && selected?.status === "in_progress",
    queryFn: () =>
      selected
        ? hub.consultations.getEncounterDraft(selected.id)
        : Promise.reject(new Error("Atendimento não selecionado.")),
  });
  const refresh = async (id: string) => {
    select(id);
    setReopening(false);
    setReason("");
    await queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] });
    await queries.invalidateQueries({ queryKey: ["encounters"] });
  };
  const start = useMutation({
    mutationFn: () =>
      hub.consultations.startConsultation({ patientId: patient.id, appointmentId: null }),
    onSuccess: ({ consultation }) => refresh(consultation.id),
  });
  const reopen = useMutation({
    mutationFn: (id: string) => hub.consultations.reopenConsultation(id, { reason: reason.trim() }),
    onSuccess: ({ consultation }) => refresh(consultation.id),
  });
  return (
    <>
      {!selected && (
        <Section title="Atendimento">
          <Message>Nenhum atendimento selecionado.</Message>
          {canWrite && (
            <Action
              label="Iniciar atendimento"
              disabled={start.isPending}
              onPress={() => start.mutate()}
            />
          )}
          {start.error && <Message error>{start.error.message}</Message>}
        </Section>
      )}
      {selected?.status === "in_progress" && canWrite && draft.isPending && (
        <Message activity="load">Carregando rascunho pessoal…</Message>
      )}
      {selected?.status === "in_progress" && draft.error && (
        <>
          <Message error>{draft.error.message}</Message>
          <Action
            label="Tentar carregar rascunho novamente"
            onPress={() => {
              void draft.refetch();
            }}
          />
        </>
      )}
      {selected?.status === "in_progress" && (!canWrite || draft.isSuccess) && (
        <>
          <TabBar
            label="Seções do atendimento"
            tabs={[
              { id: "editor", label: "Editor" },
              ...(canWrite ? [{ id: "proposals", label: "Propostas" } as const] : []),
              { id: "documents", label: "Documentos" },
            ]}
            value={section === "summary" ? "editor" : section}
            onChange={selectSection}
          />
          <EncounterEditor
            key={selected.id}
            props={props}
            encounter={selected}
            draft={draft.data?.draft ?? null}
            section={section === "summary" ? "editor" : section}
          />
          {section === "documents" ? (
            <EncounterDocuments props={props} encounter={selected} />
          ) : null}
        </>
      )}
      {selected?.status === "completed" && (
        <>
          <TabBar
            label="Seções do atendimento"
            tabs={[
              { id: "summary", label: "Resumo" },
              { id: "documents", label: "Documentos" },
            ]}
            value={section === "documents" ? "documents" : "summary"}
            onChange={selectSection}
          />
          {section === "documents" ? (
            <EncounterDocuments props={props} encounter={selected} />
          ) : (
            <>
              <CompletedSignedDocumentsHandover props={props} encounterId={selected.id} />
              <Section title="Atendimento concluído">
                <Message>{selected.title || "Consulta"}</Message>
                <Message>{selected.reasonForEncounter}</Message>
                <Message>{selected.assessment}</Message>
                <Message>{selected.plan}</Message>
                {selected.aiPreference && (
                  <Message>
                    {
                      consultationAiPreferenceOptions.find(
                        ([value]) => value === selected.aiPreference,
                      )?.[1]
                    }
                  </Message>
                )}
                {selected.aiDecisionSupportNote && (
                  <Message>{`Apoio da IA: ${selected.aiDecisionSupportNote}`}</Message>
                )}
                <Message>{richTextToPlainText(selected.richTextContentJson)}</Message>
                {canWrite && !encounter && (
                  <Action
                    label={reopening ? "Cancelar" : "Reabrir com auditoria"}
                    secondary
                    disabled={reopen.isPending}
                    onPress={() => setReopening(!reopening)}
                  />
                )}
                {canWrite && !encounter && reopening && (
                  <>
                    <Field
                      label="Motivo da reabertura"
                      value={reason}
                      onChangeText={setReason}
                      editable={!reopen.isPending}
                    />
                    <Action
                      label="Reabrir atendimento"
                      disabled={reason.trim().length < 3 || reopen.isPending}
                      onPress={() => reopen.mutate(selected.id)}
                    />
                    {reopen.error && <Message error>{reopen.error.message}</Message>}
                  </>
                )}
              </Section>
            </>
          )}
        </>
      )}
    </>
  );
}

function CompletedSignedDocumentsHandover({
  props,
  encounterId,
}: {
  props: PatientPanelProps;
  encounterId: string;
}) {
  const { hub, patient, open } = props;
  const showAlert = useClinicalAlert();
  const prescriptionsQuery = useQuery({
    queryKey: ["chart", patient.id, "prescriptions"],
    queryFn: () => hub.prescriptions.listPrescriptions(patient.id),
  });
  const examsQuery = useQuery({
    queryKey: ["chart", patient.id, "exam-requests"],
    queryFn: () => hub.documents.listExamRequests(patient.id),
  });
  const certificatesQuery = useQuery({
    queryKey: ["chart", patient.id, "certificates"],
    queryFn: () => hub.documents.listCertificates(patient.id),
  });
  const shareMutation = useMutation({
    mutationFn: (payload: { title: string; message: string }) => Share.share(payload),
  });

  const signedItems: {
    id: string;
    kind: "prescription" | "examRequest" | "certificate";
    title: string;
    signature: string;
    message: string;
  }[] = [
    ...(prescriptionsQuery.data?.prescriptions ?? [])
      .filter((item) => item.consultationId === encounterId && item.signatureDigital.trim())
      .map((item, index) => ({
        id: item.id,
        kind: "prescription" as const,
        title: `Receita ${index + 1}`,
        signature: item.signatureDigital,
        message: [
          "RECEITA MÉDICA",
          `Paciente: ${patient.fullName}`,
          ...item.medications.map(
            (med) =>
              `${med.medicationName}\nDose: ${med.dosage} | Via: ${med.route} | Frequência: ${med.frequency} | Duração: ${med.duration} | Qtd: ${med.quantity}${med.instructions ? `\n${med.instructions}` : ""}`,
          ),
          item.notes ? `Observações: ${item.notes}` : "",
          `Assinatura: ${item.signatureDigital}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      })),
    ...(examsQuery.data?.examRequests ?? [])
      .filter((item) => item.consultationId === encounterId && item.signatureDigital.trim())
      .map((item, index) => ({
        id: item.id,
        kind: "examRequest" as const,
        title: `Solicitação de exames ${index + 1}`,
        signature: item.signatureDigital,
        message: [
          "SOLICITAÇÃO DE EXAMES",
          `Paciente: ${patient.fullName}`,
          item.requestedExams.join("\n"),
          `Indicação clínica: ${item.clinicalIndication}`,
          item.notes ? `Observações: ${item.notes}` : "",
          `Assinatura: ${item.signatureDigital}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      })),
    ...(certificatesQuery.data?.medicalCertificates ?? [])
      .filter((item) => item.consultationId === encounterId && item.signatureDigital.trim())
      .map((item, index) => ({
        id: item.id,
        kind: "certificate" as const,
        title: `Atestado ${index + 1}`,
        signature: item.signatureDigital,
        message: [
          "ATESTADO MÉDICO",
          `Paciente: ${patient.fullName}`,
          item.body,
          item.startDate ? `Início: ${item.startDate}` : "",
          item.durationDays !== null ? `Duração: ${item.durationDays} dia(s)` : "",
          `Assinatura: ${item.signatureDigital}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      })),
  ];

  if (!signedItems.length) return null;

  return (
    <Section
      title="Documentos assinados · Entregar ao paciente"
      description="Compartilhe com o paciente ou imprima os documentos emitidos neste atendimento."
      icon="file-text"
    >
      {signedItems.map((item) => (
        <Section key={item.id} subtle title={item.title}>
          <Badge tone="green">Assinado</Badge>
          <Message muted>{item.signature}</Message>
          <ActionRow>
            <Action
              size="sm"
              icon="send"
              label="Compartilhar com paciente"
              disabled={shareMutation.isPending}
              onPress={() =>
                showAlert(
                  "Compartilhar documento assinado?",
                  "O documento sairá do cofre criptografado em formato legível para envio ao paciente. Confira o destinatário.",
                  [
                    { text: "Cancelar", style: "cancel" },
                    {
                      text: "Compartilhar",
                      onPress: () =>
                        shareMutation.mutate({
                          title: `${item.title} · ${patient.fullName}`,
                          message: item.message,
                        }),
                    },
                  ],
                )
              }
            />
            <Action
              size="sm"
              variant="secondary"
              icon="printer"
              label="Imprimir / PDF"
              onPress={() => open({ name: "print", kind: item.kind, id: item.id })}
            />
          </ActionRow>
        </Section>
      ))}
      {shareMutation.error ? <Message error>{shareMutation.error.message}</Message> : null}
    </Section>
  );
}
