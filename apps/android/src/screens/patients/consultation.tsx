import { activeSignedDocument } from "@pluma/client-runtime/operations";
import { ScribeReviewHistory } from "./scribe-review-history";
import { ReturnReviewPanel } from "./care-plan-panel";
import { clinicalVisitTypes, type ClinicalVisitType } from "@pluma/contracts/clinical/library";
import { ClinicalDraftShortcut, ReturnPlanCopy } from "./return-plan-copy";
import { SelectedDocumentRevisionHistory } from "./revision-history";
import {
  classifyHandoverResource,
  documentHandoverCandidate,
  handoverStatusMessage,
  resolveDocumentHandover,
} from "@pluma/client-runtime/document-handover";
import { ClosedPrivateDrafts } from "./closed-private-drafts";
import { clinicalReviewFields, clinicalReviewOptions } from "@pluma/client-runtime/rx-library";
import { encounterProposalGenerationLabel } from "@pluma/client-runtime/realtime";
import {
  consultationAiPreferenceOptions,
  consultationAllowsAi,
  type Consultation,
  type ConsultationAiPreference,
  type EncounterDraft,
  type RichTextContent,
  type UpdateConsultationInput,
} from "@pluma/contracts/consultation";
import { encounterDocumentSchema } from "@pluma/contracts/clinical/encounter-documents";
import {
  emptyRichDocumentPurpose,
  renewRichDocumentPurpose,
  richDocumentPurposeSchema,
  type RichDocumentPurpose,
  type RichDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import type { DocumentTarget, EditorScope } from "@pluma/contracts/clinical/document-review";
import { initialReviewOptions, reviewOptionsError } from "@pluma/client-runtime/document-review-ui";
import { withheldScribeReceiptsNotice } from "@pluma/client-runtime/scribe-review";
import { readYjsNote } from "@pluma/client-runtime/realtime";
import { stableJsonStringify } from "@pluma/shared/json";
import { RichPurposeFields } from "./purpose-fields";
import { DocumentReviewOptions } from "./document-review-ui";
import { usePurposeReview } from "./purpose-review";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { View } from "react-native";
import { saveArchivedSignedPdf } from "../../patient-files";
import { DocumentDeliverySection } from "./printing";
import { ClinicalSigning } from "./signing";
import { useClinicalAlert } from "../../clinical-alert";
import {
  encounterFields,
  encounterForm,
  reconcileEncounter,
  saveReviewedEncounter,
} from "./encounter-note";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import { Action, Field, Message, Section, SelectField, TabBar } from "../../ui";
import { DateField } from "../../date-field";
import { Choices } from "../controls";
import { SharedNote, useEncounterLink, useNeedsTranscription } from "./capture";
import { EncounterProposals } from "./encounter-proposals";
import { RemoteMicSyncCard, useReportAndroidActiveEncounter } from "./remote-mic-bar";
import type { PatientPanelProps } from "./types";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";

function EncounterEditor({
  props,
  encounter,
  draft,
  section,
  onReviewProposals,
}: {
  props: PatientPanelProps;
  encounter: Consultation;
  draft: EncounterDraft | null;
  section: "editor" | "proposals" | "documents";
  onReviewProposals: () => void;
}) {
  const { hub, patient, open, canWrite } = props;
  const queries = useQueryClient();
  const success = useSuccessNotice();
  const [revision, setRevision] = useState(draft?.revision ?? null);
  const [withheldNotice, setWithheldNotice] = useState<string | null>(null);
  const alert = useClinicalAlert();
  const [baseline, setBaseline] = useState<Consultation | null>(draft ? null : encounter);
  const [form, setForm] = useState(() => encounterForm(draft ?? encounter));
  const needsReview = baseline?.updatedAt !== encounter.updatedAt;
  const link = useEncounterLink(hub, encounter.id, canWrite);
  useReportAndroidActiveEncounter(
    hub,
    encounter.id,
    link.client?.doc.clientID ?? null,
    canWrite && link.connection === "connected",
  );
  const protect = useMutation({
    mutationFn: () =>
      hub.consultations.saveEncounterDraft(encounter.id, {
        ...form,
        richTextContentJson: link.client
          ? readYjsNote(link.client.doc)
          : (draft?.richTextContentJson ?? encounter.richTextContentJson),
        expectedRevision: revision,
      }),
    onSuccess: ({ draft: saved }) => {
      success.show("Rascunho pessoal protegido");
      setRevision(saved?.revision ?? null);
      queries.setQueryData(["chart", patient.id, "draft", encounter.id], { draft: saved });
    },
  });
  const prepareProposals = async () => {
    const savedSource = draft ?? encounter;
    const currentNote = link.client
      ? readYjsNote(link.client.doc)
      : savedSource.richTextContentJson;
    if (
      stableJsonStringify(form) === stableJsonStringify(encounterForm(savedSource)) &&
      stableJsonStringify(currentNote) === stableJsonStringify(savedSource.richTextContentJson)
    )
      return;
    const { draft: saved } = await hub.consultations.saveEncounterDraft(encounter.id, {
      ...form,
      richTextContentJson: currentNote,
      expectedRevision: revision,
    });
    setRevision(saved?.revision ?? null);
    queries.setQueryData(["chart", patient.id, "draft", encounter.id], { draft: saved });
  };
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
    onMutate: () => setWithheldNotice(null),
    mutationFn: (complete: boolean) => {
      if (!baseline || needsReview)
        throw new Error("Revise os campos da versão atual antes de salvar.");
      const { client } = link;
      if (!client) throw new Error("Aguarde a sincronização da evolução.");
      return saveReviewedEncounter(hub, client, baseline, form, complete, acceptSaved, revision);
    },
    onSuccess: (result, complete) => {
      setWithheldNotice(
        result.withheldReceiptIds.length
          ? withheldScribeReceiptsNotice(result.withheldReceiptIds.length)
          : null,
      );
      success.show(complete ? "Atendimento concluído" : "Atendimento salvo");
    },
    onSettled: async () => {
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] });
      await queries.invalidateQueries({ queryKey: ["encounters"] });
      await queries.invalidateQueries({
        queryKey: ["chart", patient.id, "scribe-receipts", encounter.id],
      });
    },
  });
  const busy = save.isPending || protect.isPending || discard.isPending;
  const editable = canWrite && !busy;
  const connected = link.connection === "connected";
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [draftOptionsOpen, setDraftOptionsOpen] = useState(false);
  const [sharedOpen, setSharedOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const preference = useMutation({
    mutationFn: (input: Pick<UpdateConsultationInput, "aiPreference" | "aiDecisionSupportNote">) =>
      hub.consultations.updateConsultation(encounter.id, {
        ...input,
        expectedUpdatedAt: encounter.updatedAt,
      }),
    onSuccess: async ({ consultation }) => {
      success.show("Escolha sobre IA registrada");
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
  const needsTranscription = useNeedsTranscription(hub, canWrite && aiAllowed);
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
            key={encounter.id + ":" + (encounter.aiPreferenceRecordedAt ?? "initial")}
            choiceAt={encounter.aiPreferenceRecordedAt ?? null}
            props={props}
            encounterId={encounter.id}
            client={link.client}
            manualSections={{
              motivo: form.reasonForEncounter,
              avaliação: form.assessment,
              conduta: form.plan,
            }}
            recording={link.recording}
            generatingAutomatically={link.proposalGeneration === "generating"}
            editable={editable}
            prepareProposals={prepareProposals}
          />
        ))}
      {section === "editor" && encounter.status === "in_progress" && (
        <ReturnReviewPanel props={props} consultationId={encounter.id} />
      )}
      <View style={{ display: section === "editor" ? "flex" : "none" }}>
        {canWrite && aiAllowed && (
          <Section title="Gravação do atendimento">
            <Action
              label="Abrir captura de áudio"
              disabled={!editable}
              onPress={() =>
                open({ name: "capture", patientId: patient.id, encounterId: encounter.id })
              }
            />
            <RemoteMicSyncCard link={link} needsTranscription={needsTranscription} />
            {needsTranscription && !link.recording && (
              <Action
                secondary
                label="Configurar transcrição"
                onPress={() => open({ name: "settings", section: "ai" })}
              />
            )}
            <Message>
              {link.proposalGeneration
                ? encounterProposalGenerationLabel[link.proposalGeneration]
                : needsTranscription && !link.recording
                  ? "Configure a transcrição para gravar o atendimento."
                  : "Ao parar a gravação, a IA prepara propostas para sua revisão."}
            </Message>
            <Action label="Revisar propostas" secondary onPress={onReviewProposals} />
          </Section>
        )}
        <Section title="Atendimento em andamento">
          <Section title="Uso de IA">
            {canWrite && encounter.aiPreference && !aiOpen ? (
              <>
                <Message>
                  {aiOptions.find(([value]) => value === encounter.aiPreference)?.[1]}
                </Message>
                <Action label="Alterar uso de IA" secondary onPress={() => setAiOpen(true)} />
              </>
            ) : (
              <>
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
                        label={preference.isPending ? "Registrando…" : "Registrar apoio da IA"}
                        loading={preference.isPending}
                        secondary
                        disabled={!editable || preference.isPending || aiNote === null}
                        onPress={() => preference.mutate({ aiDecisionSupportNote: aiNote ?? "" })}
                      />
                    </>
                  ) : (
                    <Message>{encounter.aiDecisionSupportNote}</Message>
                  ))}
                {preference.error && <Message error>{preference.error.message}</Message>}
                {canWrite && encounter.aiPreference && (
                  <Action label="Recolher uso de IA" secondary onPress={() => setAiOpen(false)} />
                )}
              </>
            )}
          </Section>
          {encounterFields.map(([key, label]) =>
            key === "consultationDate" ? (
              <DateField
                key={key}
                label={label}
                value={form[key]}
                disabled={!editable}
                clearable={false}
                onChangeText={(value) =>
                  setForm({
                    ...form,
                    [key]: value,
                    ...(value !== form.consultationDate && { clinicalReview: {} }),
                  })
                }
              />
            ) : (
              <Field
                key={key}
                label={label}
                value={form[key]}
                multiline={key !== "title"}
                editable={editable}
                onChangeText={(value) => setForm({ ...form, [key]: value })}
              />
            ),
          )}
          {canWrite && (
            <>
              <ClinicalDraftShortcut
                hub={hub}
                encounter={encounter}
                assessment={form.assessment}
                plan={form.plan}
                disabled={!editable || needsReview}
                change={(field, text) => setForm((current) => ({ ...current, [field]: text }))}
              />
              <ReturnPlanCopy
                key={encounter.id}
                hub={hub}
                patientId={patient.id}
                consultationId={encounter.id}
                plan={form.plan}
                disabled={!editable || needsReview}
                onApply={(plan) => setForm((current) => ({ ...current, plan }))}
              />
            </>
          )}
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
          {clinicalReviewFields
            .filter(([key]) => reviewOpen || (form.clinicalReview[key] ?? "unknown") === "unknown")
            .map(([key, label]) => (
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
          {clinicalReviewFields.some(
            ([key]) => (form.clinicalReview[key] ?? "unknown") !== "unknown",
          ) && (
            <Action
              label={reviewOpen ? "Recolher revisão clínica" : "Revisão clínica respondida"}
              secondary
              onPress={() => setReviewOpen(!reviewOpen)}
            />
          )}
          {link.error && <Message error>{link.error}</Message>}
          {canWrite && (
            <>
              <Action
                label={draftOptionsOpen ? "Recolher opções do rascunho" : "Opções do rascunho"}
                secondary
                onPress={() => setDraftOptionsOpen(!draftOptionsOpen)}
              />
              {draftOptionsOpen && (
                <>
                  <Action
                    label={protect.isPending ? "Protegendo rascunho…" : "Proteger rascunho pessoal"}
                    loading={protect.isPending}
                    secondary
                    disabled={!editable}
                    onPress={() => protect.mutate()}
                  />
                  {revision !== null && (
                    <Action
                      label={
                        discard.isPending ? "Descartando rascunho…" : "Descartar rascunho pessoal"
                      }
                      loading={discard.isPending}
                      secondary
                      disabled={!editable}
                      onPress={() => {
                        alert("Descartar rascunho?", "A evolução compartilhada será preservada.", [
                          { text: "Cancelar", style: "cancel" },
                          {
                            text: "Descartar",
                            style: "destructive",
                            onPress: () => discard.mutate(),
                          },
                        ]);
                      }}
                    />
                  )}
                </>
              )}
              <Action
                label={
                  save.isPending && !save.variables ? "Salvando atendimento…" : "Salvar atendimento"
                }
                loading={save.isPending && !save.variables}
                disabled={!editable || !connected || needsReview}
                onPress={() => save.mutate(false)}
              />
              <Action
                label={
                  save.isPending && save.variables
                    ? "Concluindo atendimento…"
                    : "Revisar e concluir"
                }
                loading={save.isPending && save.variables}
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
              {!connected && (
                <Message muted>
                  Aguarde a sincronização da evolução para salvar ou concluir.
                </Message>
              )}
              {connected &&
                ![form.reasonForEncounter, form.assessment, form.plan].every((v) => v.trim()) && (
                  <Message muted>Para concluir, preencha motivo, avaliação e conduta.</Message>
                )}
              {withheldNotice && <Message error>{withheldNotice}</Message>}
              <FeedbackSlot success={success.notice} />
            </>
          )}
        </Section>
        {link.client && connected ? (
          <>
            <Action
              label={sharedOpen ? "Recolher evolução compartilhada" : "Evolução compartilhada"}
              secondary
              onPress={() => setSharedOpen(!sharedOpen)}
            />
            <View style={{ display: sharedOpen ? "flex" : "none" }}>
              <SharedNote
                key={encounter.id}
                hub={hub}
                visitType={encounter.visitType ?? null}
                variableContext={{
                  patient,
                  clinician: props.user,
                  consultationDate: encounter.consultationDate,
                }}
                client={link.client}
                editable={editable}
                manual={!aiAllowed}
              />
            </View>
          </>
        ) : (
          <Section title="Evolução">
            {canWrite &&
            (link.connection === "connecting" || link.connection === "reconnecting") ? (
              <Message muted activity="sync">
                Sincronizando a evolução… O texto atual fica visível abaixo.
              </Message>
            ) : null}
            <Message>
              {richTextToPlainText(encounter.richTextContentJson) || "Sem evolução registrada."}
            </Message>
          </Section>
        )}
        <ScribeReviewHistory
          key={encounter.id}
          hub={hub}
          encounterId={encounter.id}
          patientId={patient.id}
        />
      </View>
    </>
  );
}

const documentList = Schema.Struct({ documents: Schema.Array(encounterDocumentSchema) });
const documentResponse = Schema.Struct({ document: encounterDocumentSchema });
const documentPurposes = [
  ["internal_record", "Registro interno"],
  ["referral", "Encaminhamento"],
  ["circumstantial_report", "Relatório circunstanciado"],
  ["specialized_report", "Relatório especializado"],
  ["guidance", "Orientações"],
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
  const [historyId, setHistoryId] = useState<string>();
  const [deliveryId, setDeliveryId] = useState<string>();
  const deliveryItem = list.data?.documents.find((item) => item.id === deliveryId);
  const deliveryArchives = useQuery({
    queryKey: ["chart", patient.id, "documents"],
    queryFn: () => hub.documents.listPatientDocuments(patient.id),
    enabled: Boolean(
      deliveryItem &&
      deliveryItem.certification &&
      deliveryItem.issue?.mode === "electronic_candidate",
    ),
    refetchOnMount: "always",
    retry: false,
  });
  const epoch = hub.http.accessEpoch();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [purpose, setPurpose] = useState<RichDocumentPurpose>({ kind: "internal_record" });
  const [requestId, setRequestId] = useState("");
  const [options, setOptions] = useState(initialReviewOptions);
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const begin = (item: typeof encounterDocumentSchema.Type | null) => {
    setEditing(item);
    setTitle(item?.title ?? "");
    setText("");
    setPurpose(
      item?.purpose
        ? item.certification
          ? renewRichDocumentPurpose(item.purpose)
          : item.purpose
        : { kind: "internal_record" },
    );
    setRequestId(hub.newRequestId());
    setOptions(initialReviewOptions());
  };
  const choose = (kind: RichDocumentPurpose["kind"], label: string) => {
    if (editing) return;
    setPurpose(kind === "internal_record" ? { kind } : emptyRichDocumentPurpose(kind));
    setTitle(kind === "internal_record" ? "" : label);
    setRequestId(hub.newRequestId());
    setText("");
    setOptions(initialReviewOptions());
  };
  const guard = () => {
    if (!writable || !props.assertEncounterCurrent)
      throw new Error("O atendimento não está confirmado para edição.");
    props.assertEncounterCurrent();
    const scope = props.encounterContext;
    if (
      scope?.kind !== "active" ||
      scope.encounter.id !== encounter.id ||
      scope.patientId !== patient.id
    )
      throw new Error("O contexto do atendimento mudou.");
    return scope;
  };
  const verifyTarget = () => {
    guard();
    if (!editing) return;
    const cached = queries.getQueryState<NonNullable<typeof list.data>>(key);
    const current =
      cached?.status === "success" && !cached.isInvalidated
        ? cached.data?.documents.find((item) => item.id === editing.id)
        : undefined;
    if (
      !current ||
      current.patientId !== patient.id ||
      current.consultationId !== encounter.id ||
      current.updatedAt !== editing.updatedAt ||
      !editing.sourceHead ||
      current.sourceHead !== editing.sourceHead
    )
      throw new Error("O documento ou sua revisão mudou. Recarregue antes de editar.");
  };
  const currentScope = (): EditorScope => {
    verifyTarget();
    const scope = guard();
    return {
      kind: "active",
      patientId: patient.id,
      consultationId: encounter.id,
      expectedEncounterUpdatedAt: scope.revision,
      expectedDraftRevision: null,
    };
  };
  const contentJson: RichTextContent = {
    type: "doc",
    content: [
      ...(editing?.contentJson.content ?? []),
      ...text
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })),
    ],
  };
  const kind =
    purpose.kind === "referral"
      ? "referral"
      : purpose.kind === "guidance"
        ? "guidance"
        : purpose.kind === "internal_record"
          ? (editing?.kind ?? "custom")
          : "report";
  const content: RichDocumentContent | null = editing
    ? {
        kind: "encounterDocument",
        purpose,
        title: title.trim(),
        documentKind: kind,
        templateId: editing.templateId,
        contentJson,
      }
    : null;
  const token = stableJsonStringify(content);
  const target: DocumentTarget | null = editing?.sourceHead
    ? {
        operation: editing.certification ? "amend" : "certify",
        id: editing.id,
        expectedUpdatedAt: editing.updatedAt,
        expectedSourceHead: editing.sourceHead,
      }
    : null;
  const review = usePurposeReview({
    props,
    draft: {
      token,
      scopeForReview: async (reviewedToken) => {
        if (reviewedToken !== token) throw new Error("O conteúdo mudou.");
        return currentScope();
      },
      assertPreparedReview: (reviewedToken, scope) => {
        if (
          reviewedToken !== token ||
          stableJsonStringify(currentScope()) !== stableJsonStringify(scope)
        )
          throw new Error("O documento ou o contexto mudou.");
      },
      consumed: (reviewedToken) => reviewedToken === token,
    },
    target,
    content,
    options,
    verifyTarget,
    onSaved: async () => {
      setEditing(undefined);
      setOptions(initialReviewOptions());
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const save = useMutation({
    mutationFn: async () => {
      verifyTarget();
      if (!title.trim()) throw new Error("Informe o título do documento.");
      const checked = Schema.decodeUnknownResult(richDocumentPurposeSchema, {
        onExcessProperty: "error",
      })(purpose);
      if (checked._tag === "Failure") throw new Error("Confira as datas e os campos do rascunho.");
      if (editing?.certification)
        throw new Error("Uma revisão aprovada precisa de adendo conferido.");
      const body = { title: title.trim(), kind, purpose: checked.success, contentJson };
      return editing
        ? hub.request(`${path}/${encodeURIComponent(editing.id)}`, documentResponse, {
            method: "PATCH",
            body: { ...body, expectedUpdatedAt: editing.updatedAt },
          })
        : hub.request(path, documentResponse, {
            method: "POST",
            body: { ...body, requestId, templateId: null },
          });
    },
    onSuccess: async ({ document: saved }) => {
      await queries.invalidateQueries({ queryKey: key });
      if (purpose.kind === "internal_record") setEditing(undefined);
      else begin(saved);
    },
  });
  const pending = save.isPending || review.pending;
  const formalError = reviewOptionsError(options, subject);
  return (
    <Section title="Documentos do atendimento">
      {list.isPending && <Message activity="load">Carregando documentos do atendimento…</Message>}
      {list.error && <Message error>{list.error.message}</Message>}
      {list.isSuccess && list.data.documents.length === 0 && (
        <Message muted>Nenhum documento neste atendimento.</Message>
      )}
      {list.data?.documents.map((item) => (
        <Section key={item.id} title={item.title}>
          <Message>
            {richTextToPlainText(item.contentJson) ||
              (item.purpose && item.purpose.kind !== "internal_record"
                ? "Rascunho de finalidade estruturada."
                : "Registro interno.")}
          </Message>
          {item.purpose && item.purpose.kind !== "internal_record" && (
            <Message muted>
              {item.certification ? "Versão aprovada" : "Rascunho compartilhado, não emitido"}
            </Message>
          )}
          <Action
            label={historyId === item.id ? "Fechar histórico" : "Ver histórico de " + item.title}
            secondary
            onPress={() => setHistoryId(historyId === item.id ? undefined : item.id)}
          />
          {historyId === item.id && (
            <SelectedDocumentRevisionHistory
              key={item.id}
              hub={hub}
              patientId={patient.id}
              documentId={item.id}
              sourceHead={item.sourceHead}
            />
          )}
          {item.certification &&
            item.issue &&
            item.issue.mode !== "clinical_record" &&
            epoch !== null && (
              <>
                <Action
                  label={
                    deliveryId === item.id ? "Fechar entrega ao paciente" : "Entrega ao paciente"
                  }
                  secondary
                  onPress={() => setDeliveryId(deliveryId === item.id ? undefined : item.id)}
                />
                {deliveryId === item.id &&
                  (item.issue.mode === "electronic_candidate" && deliveryArchives.isPending ? (
                    <Message activity="load">Conferindo arquivo assinado…</Message>
                  ) : item.issue.mode === "electronic_candidate" && deliveryArchives.isError ? (
                    <Message error>
                      Não foi possível verificar o PDF original assinado deste documento.
                    </Message>
                  ) : (
                    <DocumentDeliverySection
                      hub={hub}
                      epoch={epoch}
                      canWrite={canWrite}
                      patientId={patient.id}
                      documentType="encounterDocument"
                      documentId={item.id}
                      sourceHead={item.sourceHead}
                      issue={item.issue}
                      signedOriginal={
                        item.issue.mode === "electronic_candidate" && item.sourceHead
                          ? activeSignedDocument(
                              deliveryArchives.data?.patientDocuments ?? [],
                              patient.id,
                              "encounterDocument",
                              item.id,
                              item.sourceHead,
                            )
                          : undefined
                      }
                      legacyDeliveredAt={item.deliveredAt}
                    />
                  ))}
              </>
            )}
          {writable && editing === undefined && (
            <Action
              label={item.certification ? "Preparar adendo" : "Editar documento"}
              secondary
              onPress={() => begin(item)}
            />
          )}
        </Section>
      ))}
      {writable && editing === undefined && (
        <Action label="Novo documento" onPress={() => begin(null)} />
      )}
      {writable && editing !== undefined && review.step}
      {writable && editing !== undefined && !review.active && (
        <>
          {!editing && (
            <>
              <Message muted>
                Para atestados e exames, use os painéis próprios. Escolha aqui a finalidade do
                registro adicional.
              </Message>
              <Choices
                label="Finalidade do registro adicional"
                disabled={pending}
                values={documentPurposes}
                value={purpose.kind}
                change={(value) =>
                  choose(value, documentPurposes.find(([id]) => id === value)?.[1] ?? value)
                }
              />
            </>
          )}
          <Field
            label="Título do documento"
            value={title}
            onChangeText={setTitle}
            editable={!pending && purpose.kind === "internal_record"}
            maxLength={200}
          />
          {purpose.kind === "internal_record" ? (
            <>
              <Message muted>
                Registro interno de texto livre; não autoriza entrega como documento médico externo.
              </Message>
              <Field
                label={editing ? "Acrescentar ao documento" : "Texto do documento"}
                value={text}
                onChangeText={setText}
                editable={!pending}
                multiline
              />
            </>
          ) : (
            <RichPurposeFields purpose={purpose} onChange={setPurpose} disabled={pending} />
          )}
          {editing && purpose.kind !== "internal_record" ? (
            <DocumentReviewOptions
              hub={hub}
              options={options}
              subject={subject}
              onChange={setOptions}
              amendment
              disabled={pending}
            />
          ) : editing ? (
            <Field
              label={
                editing.certification ? "Justificativa do adendo" : "Justificativa da aprovação"
              }
              value={options.amendmentReason}
              multiline
              editable={!pending}
              onChangeText={(amendmentReason) => setOptions({ ...options, amendmentReason })}
            />
          ) : null}
          {formalError && <Message error>{formalError}</Message>}
          {save.error && <Message error>{save.error.message}</Message>}
          {review.error && <Message error>{review.error}</Message>}
          {!editing?.certification && (
            <Action
              label={save.isPending ? "Salvando documento…" : "Salvar documento"}
              loading={save.isPending}
              disabled={pending || !title.trim()}
              onPress={() => save.mutate()}
            />
          )}
          {editing && (
            <Action
              label={editing.certification ? "Revisar adendo" : "Revisar versão final"}
              disabled={
                pending || !target || !!formalError || options.amendmentReason.trim().length < 5
              }
              onPress={review.prepare}
            />
          )}
          <Action
            label="Cancelar"
            secondary
            disabled={pending}
            onPress={() => setEditing(undefined)}
          />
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
  const [reopenReview, setReopenReview] = useState<{ id: string; updatedAt: string } | null>(null);
  const reopening = reopenReview !== null && reopenReview.id === selected?.id;
  const reviewCurrent = reopening && reopenReview.updatedAt === selected?.updatedAt;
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
    setReopenReview(null);
    setReason("");
    await queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] });
    await queries.invalidateQueries({ queryKey: ["encounters"] });
  };
  const [visitType, setVisitType] = useState<ClinicalVisitType | "">("");
  const start = useMutation({
    mutationFn: () =>
      hub.consultations.startConsultation({
        patientId: patient.id,
        appointmentId: null,
        ...(visitType && { visitType }),
      }),
    onSuccess: ({ consultation }) => refresh(consultation.id),
  });
  const reopen = useMutation({
    mutationFn: (input: { id: string; expectedUpdatedAt: string; reason: string }) =>
      hub.consultations.reopenConsultation(input.id, {
        expectedUpdatedAt: input.expectedUpdatedAt,
        reason: input.reason,
      }),
    onError: () => queries.invalidateQueries({ queryKey: ["chart", patient.id, "consultations"] }),
    onSuccess: ({ consultation }) => refresh(consultation.id),
  });
  return (
    <>
      {!selected && (
        <Section title="Atendimento">
          <Message>Nenhum atendimento selecionado.</Message>
          {canWrite && (
            <SelectField
              label="Tipo de consulta"
              options={[["", "Não informado"], ...clinicalVisitTypes]}
              value={visitType}
              onChange={setVisitType}
            />
          )}
          {canWrite && (
            <Action
              label={start.isPending ? "Iniciando atendimento…" : "Iniciar atendimento"}
              loading={start.isPending}
              disabled={start.isPending}
              onPress={() => start.mutate()}
            />
          )}
          {start.error && <Message error>{start.error.message}</Message>}
        </Section>
      )}
      {selected?.status === "in_progress" && canWrite && draft.isPending && (
        <Skeleton format="detail" />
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
              { id: "editor", label: "Evolução" },
              ...(canWrite && consultationAllowsAi(selected.aiPreference)
                ? [{ id: "proposals", label: "Propostas IA" } as const]
                : []),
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
            onReviewProposals={() => selectSection("proposals")}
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
              <Section title="Atendimento concluído">
                <Message>{selected.title || "Consulta"}</Message>
                <Message>{`Motivo: ${selected.reasonForEncounter}`}</Message>
                <Message>{`Avaliação: ${selected.assessment}`}</Message>
                <Message>{`Conduta: ${selected.plan}`}</Message>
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
                <Message>{`Evolução: ${richTextToPlainText(selected.richTextContentJson)}`}</Message>
                <ScribeReviewHistory
                  key={selected.id}
                  hub={props.hub}
                  encounterId={selected.id}
                  patientId={patient.id}
                />
                {canWrite && !encounter && (
                  <Action
                    label={reopening ? "Cancelar" : "Reabrir com auditoria"}
                    secondary
                    disabled={reopen.isPending}
                    onPress={() => {
                      setReopenReview(
                        reopening ? null : { id: selected.id, updatedAt: selected.updatedAt },
                      );
                      setReason("");
                      reopen.reset();
                    }}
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
                      label={reopen.isPending ? "Reabrindo atendimento…" : "Reabrir atendimento"}
                      loading={reopen.isPending}
                      disabled={!reviewCurrent || reason.trim().length < 3 || reopen.isPending}
                      onPress={() => {
                        if (reviewCurrent)
                          reopen.mutate({
                            id: selected.id,
                            expectedUpdatedAt: reopenReview.updatedAt,
                            reason: reason.trim(),
                          });
                      }}
                    />
                    {!reviewCurrent && (
                      <Message error>
                        O atendimento mudou. Cancele e revise o registro atualizado antes de
                        reabrir.
                      </Message>
                    )}
                    {reopen.error && <Message error>{reopen.error.message}</Message>}
                  </>
                )}
              </Section>
              <CompletedSignedDocumentsHandover props={props} encounterId={selected.id} />
              {canWrite && (
                <ClosedPrivateDrafts key={selected.id} props={props} encounter={selected} />
              )}
              <ConsultationCertification props={props} encounter={selected} />
            </>
          )}
        </>
      )}
    </>
  );
}

function ConsultationCertification({
  props,
  encounter,
}: {
  props: PatientPanelProps;
  encounter: Consultation;
}) {
  const { hub, patient, canWrite } = props;
  const documents = useQuery({
    queryKey: ["chart", patient.id, "documents"],
    queryFn: () => hub.documents.listPatientDocuments(patient.id),
  });
  const signed =
    documents.data?.patientDocuments.filter(
      (item) =>
        item.signedPdf?.sourceKind === "consultation" && item.signedPdf.sourceId === encounter.id,
    ) ?? [];
  const current = signed.find(
    (item) => !!encounter.sourceHead && item.signedPdf?.sourceHead === encounter.sourceHead,
  );
  const alert = useClinicalAlert();
  const save = useMutation({
    mutationFn: async () => {
      if (!current?.signedPdf) throw new Error("PDF assinado indisponível.");
      return saveArchivedSignedPdf(hub, patient.id, current.id, current.signedPdf.sha256, true);
    },
  });
  return (
    <Section title="Certificação da consulta">
      {current && (
        <>
          <Message>Consulta assinada · ICP-Brasil (PAdES)</Message>
          <Action
            label={
              save.isPending ? "Salvando PDF assinado…" : "Salvar PDF assinado para compartilhar"
            }
            loading={save.isPending}
            disabled={save.isPending}
            onPress={() =>
              alert("Salvar consulta assinada?", "Confira o destino. O PDF sairá do cofre.", [
                { text: "Cancelar", style: "cancel" },
                { text: "Salvar", onPress: () => save.mutate() },
              ])
            }
          />
        </>
      )}
      {save.error && <Message error>{save.error.message}</Message>}
      {signed.length > 0 && (
        <Message muted>
          Os PDFs assinados, inclusive versões anteriores, permanecem nos documentos do paciente.
          Envie o PDF original; a impressão não conserva a assinatura digital.
        </Message>
      )}
      {canWrite && documents.isSuccess && !current && (
        <ClinicalSigning
          key={encounter.updatedAt}
          hub={hub}
          kind="consultation"
          id={encounter.id}
          updatedAt={encounter.updatedAt}
          sourceHead={encounter.sourceHead}
          patientId={patient.id}
        />
      )}
    </Section>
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
  const prescriptionsQuery = useQuery({
    queryKey: ["chart", patient.id, "prescriptions"],
    queryFn: () => hub.prescriptions.listPrescriptions(patient.id),
  });
  const examsQuery = useQuery({
    queryKey: ["chart", patient.id, "exams"],
    queryFn: () => hub.documents.listExamRequests(patient.id),
  });
  const certificatesQuery = useQuery({
    queryKey: ["chart", patient.id, "certificates"],
    queryFn: () => hub.documents.listCertificates(patient.id),
  });
  const prescriptionResource = classifyHandoverResource("receitas", prescriptionsQuery);
  const examResource = classifyHandoverResource("exames", examsQuery);
  const certificateResource = classifyHandoverResource("atestados", certificatesQuery);
  const state = resolveDocumentHandover([prescriptionResource, examResource, certificateResource]);
  const items = [
    ...(prescriptionResource.state === "confirmed"
      ? (prescriptionsQuery.data?.prescriptions ?? [])
      : []
    )
      .filter(
        (item) =>
          item.consultationId === encounterId &&
          Boolean(documentHandoverCandidate("prescription", patient.id, item)),
      )
      .map((item, index) => ({
        id: item.id,
        kind: "prescription" as const,
        title: "Receita " + (index + 1),
      })),
    ...(examResource.state === "confirmed" ? (examsQuery.data?.examRequests ?? []) : [])
      .filter(
        (item) =>
          item.consultationId === encounterId &&
          Boolean(documentHandoverCandidate("examRequest", patient.id, item)),
      )
      .map((item, index) => ({
        id: item.id,
        kind: "examRequest" as const,
        title: "Solicitação de exames " + (index + 1),
      })),
    ...(certificateResource.state === "confirmed"
      ? (certificatesQuery.data?.medicalCertificates ?? [])
      : []
    )
      .filter(
        (item) =>
          item.consultationId === encounterId &&
          Boolean(documentHandoverCandidate("medicalCertificate", patient.id, item)),
      )
      .map((item, index) => ({
        id: item.id,
        kind: "certificate" as const,
        title: "Atestado " + (index + 1),
      })),
  ];
  return (
    <Section title="Documentos revisados · Entregar ao paciente" icon="file-text">
      {state.kind !== "ready" ? (
        <>
          <Message error={state.failed.length > 0}>{handoverStatusMessage(state)}</Message>
          {state.failed.length > 0 && (
            <Action
              label="Tentar carregar documentos novamente"
              secondary
              onPress={() =>
                void Promise.all([
                  prescriptionsQuery.refetch(),
                  examsQuery.refetch(),
                  certificatesQuery.refetch(),
                ])
              }
            />
          )}
        </>
      ) : items.length === 0 ? (
        <Message muted>Nenhum documento disponível para entrega neste atendimento.</Message>
      ) : null}
      {items.map((item) => (
        <Section
          key={item.id}
          subtle
          title={item.title}
          accessibilityLabel={"Abrir documento e opções de entrega: " + item.title}
          onPress={
            state.kind === "ready"
              ? () => open({ name: "print", kind: item.kind, id: item.id })
              : undefined
          }
        >
          <Message muted>Abrir documento e opções de entrega</Message>
        </Section>
      ))}
    </Section>
  );
}
