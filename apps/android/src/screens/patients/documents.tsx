import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { useState } from "react";
import type {
  PatientDocument,
  CreatePatientDocumentInput,
} from "@pluma/contracts/patient-document";
import type {
  HistoricalPdfImportPreviewOutput,
  HistoricalPdfReassociatePreviewOutput,
} from "@pluma/contracts/patient-import";
import { createImportOperations } from "@pluma/client-runtime/operations/imports";
import {
  choosePatientFile,
  documentExportProblem,
  saveSelectedPatientDocument,
  type SelectedPatientFile,
} from "../../patient-files";
import {
  Action,
  Banner,
  Dialog,
  EmptyState,
  Field,
  Message,
  Section,
  SelectField,
  SwitchRow,
} from "../../ui";
import type { PatientPanelProps } from "./types";
import { Skeleton } from "../../skeleton";

const documentTypes: ReadonlyArray<readonly [CreatePatientDocumentInput["documentType"], string]> =
  [
    ["exam_result", "Resultado de exame"],
    ["report", "Laudo"],
    ["image", "Imagem"],
    ["pdf", "PDF"],
    ["other", "Outro"],
  ];

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024)).toLocaleString("pt-BR")} KB`;
}

function DocumentUpload({
  hub,
  patient,
  encounter,
  assertEncounterCurrent,
  close,
}: PatientPanelProps & { close: () => void }) {
  const queries = useQueryClient();
  const [requestId] = useState(() => hub.newRequestId());
  const [file, setFile] = useState<SelectedPatientFile>();
  const [title, setTitle] = useState("");
  const [documentType, setDocumentType] =
    useState<CreatePatientDocumentInput["documentType"]>("exam_result");
  const [resultText, setResultText] = useState("");
  const [notes, setNotes] = useState("");
  const checkContext = () => {
    if (!assertEncounterCurrent) throw new Error("O contexto do atendimento não está disponível.");
    assertEncounterCurrent();
  };
  const choose = useMutation({
    mutationFn: async () => {
      checkContext();
      const selected = await choosePatientFile(hub);
      checkContext();
      return selected;
    },
    onSuccess: (selected) => {
      if (!selected) return;
      setFile(selected);
      setTitle(selected.fileName.replace(/\.[^.]+$/u, "").slice(0, 200));
    },
  });
  const upload = useMutation({
    mutationFn: async () => {
      checkContext();
      if (!file) throw new Error("Selecione o arquivo que será anexado.");
      const { accessEpoch, ...content } = file;
      if (accessEpoch !== hub.http.accessEpoch())
        throw new Error("O contexto de acesso mudou. Selecione o arquivo novamente.");
      return hub.documents.uploadPatientDocument({
        requestId,
        patientId: patient.id,
        consultationId: encounter?.id ?? null,
        documentType,
        title: title.trim(),
        ...content,
        resultText,
        notes,
      });
    },
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "documents"] });
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "timeline"] });
      close();
    },
  });
  const busy = choose.isPending || upload.isPending;
  return (
    <Dialog
      title="Anexar documento"
      subtitle={patient.fullName}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <Message muted>
        PDF, imagens, TXT ou CSV de até 10 MB. O arquivo será guardado no cofre do paciente.
      </Message>
      <Action
        secondary
        icon="file-text"
        label={choose.isPending ? "Lendo arquivo…" : file ? "Trocar arquivo" : "Escolher arquivo"}
        loading={choose.isPending}
        disabled={busy}
        onPress={() => choose.mutate()}
      />
      {file && <Message>{`${file.fileName} · ${fileSize(file.sizeBytes)}`}</Message>}
      {choose.isSuccess && choose.data === null && <Message muted>Seleção cancelada.</Message>}
      <Field
        label="Título do documento"
        value={title}
        maxLength={200}
        editable={!busy}
        onChangeText={setTitle}
      />
      <SelectField
        label="Tipo do documento"
        options={documentTypes}
        value={documentType}
        disabled={busy}
        onChange={setDocumentType}
      />
      <Field
        label="Resultado transcrito (opcional)"
        multiline
        value={resultText}
        maxLength={8000}
        editable={!busy}
        onChangeText={setResultText}
      />
      <Field
        label="Observações (opcional)"
        multiline
        value={notes}
        maxLength={4000}
        editable={!busy}
        onChangeText={setNotes}
      />
      <Message muted>
        {encounter
          ? "Vinculado ao atendimento em andamento."
          : "Vinculado ao prontuário, sem atendimento em andamento."}
      </Message>
      {choose.error && <Message error>{formatUserError(choose.error)}</Message>}
      {upload.error && <Message error>{formatUserError(upload.error)}</Message>}
      <Action
        label="Salvar documento no prontuário"
        loading={upload.isPending}
        activity="upload"
        disabled={busy || !file || !title.trim()}
        onPress={() => upload.mutate()}
      />
      <Action secondary label="Cancelar" disabled={busy} onPress={close} />
    </Dialog>
  );
}

function DocumentDownload({
  hub,
  patient,
  document,
  close,
}: Pick<PatientPanelProps, "hub" | "patient"> & { document: PatientDocument; close: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [openWhenSaved, setOpenWhenSaved] = useState(false);
  const download = useMutation({
    mutationFn: (
      resume: Extract<import("../../patient-files").OriginalExportResult, object> | undefined,
    ) => saveSelectedPatientDocument(hub, patient.id, document, openWhenSaved, resume),
    onSuccess: (saved) => {
      if (saved === true) setAcknowledged(false);
    },
  });
  return (
    <Dialog
      title="Salvar cópia do documento"
      subtitle={patient.fullName}
      onClose={() => {
        if (!download.isPending) close();
      }}
    >
      <Message>{`${document.title}\n${document.fileName} · ${fileSize(document.sizeBytes)}`}</Message>
      {document.signedPdf &&
        (document.signedPdf.sourceOrigin === "external_reviewed" ||
          (document.signedPdf.sourceKind !== "consultation" &&
            !document.signedPdf.issueReviewDigest)) && (
          <Message muted>Arquivo histórico. Não utilize como nova emissão revisada.</Message>
        )}
      {document.signedPdf && (
        <Message>
          {document.signedPdf.detachedSignatureDocumentId
            ? document.signedPdf.detachedSignature
              ? "Assinatura destacada: salve os dois arquivos originais PDF e P7S juntos."
              : "Par histórico sem vínculo criptográfico confirmado. Consulte os arquivos no navegador."
            : "Envie o PDF original para preservar a assinatura digital. Imprimir gera uma cópia em papel sem validade digital."}
        </Message>
      )}
      <Banner tone="warning">
        A cópia ficará sem a criptografia do cofre. Escolha um destino controlado e confira o
        aplicativo usado para abri-la.
      </Banner>
      <SwitchRow
        label="Conferi o documento e o destino"
        description="Autorizo salvar uma cópia sem criptografia."
        value={acknowledged}
        disabled={download.isPending}
        onValueChange={setAcknowledged}
      />
      {!document.signedPdf?.detachedSignatureDocumentId && (
        <SwitchRow
          label="Abrir depois de salvar"
          description="O Android perguntará qual aplicativo usar."
          value={openWhenSaved}
          disabled={download.isPending}
          onValueChange={setOpenWhenSaved}
        />
      )}
      {download.error && <Message error>{download.error.message}</Message>}
      {download.isSuccess && (
        <Message>
          {download.data === true
            ? "Cópia salva no destino escolhido."
            : typeof download.data === "object"
              ? "PDF salvo, P7S não salvo. O par está incompleto; não o entregue como documento assinado."
              : "Seleção cancelada. Nenhuma cópia foi salva."}
        </Message>
      )}
      <Action
        label={
          typeof download.data === "object"
            ? "Salvar P7S faltante"
            : document.signedPdf?.detachedSignature
              ? "Salvar PDF e P7S"
              : document.signedPdf
                ? "Salvar PDF original"
                : "Escolher destino e salvar cópia"
        }
        loading={download.isPending}
        activity="download"
        disabled={!acknowledged || download.isPending}
        onPress={() =>
          download.mutate(typeof download.data === "object" ? download.data : undefined)
        }
      />
      <Action secondary label="Fechar" disabled={download.isPending} onPress={close} />
    </Dialog>
  );
}

function HistoricalPdfImportDialog({
  hub,
  patient,
  encounter,
  assertEncounterCurrent,
  close,
}: PatientPanelProps & { close: () => void }) {
  const queries = useQueryClient();
  const imports = createImportOperations(hub.origin, hub.http);
  const [requestId, setRequestId] = useState(() => hub.newRequestId());
  const [file, setFile] = useState<SelectedPatientFile>();
  const [title, setTitle] = useState("");
  const [originLabel, setOriginLabel] = useState("");
  const [preview, setPreview] = useState<HistoricalPdfImportPreviewOutput | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const checkContext = () => {
    if (!assertEncounterCurrent) throw new Error("O contexto do atendimento não está disponível.");
    assertEncounterCurrent();
  };

  const choose = useMutation({
    mutationFn: async () => {
      checkContext();
      const selected = await choosePatientFile(hub);
      checkContext();
      return selected;
    },
    onSuccess: (selected) => {
      if (!selected) return;
      setFile(selected);
      setPreview(null);
      setConfirmed(false);
      setTitle(selected.fileName.replace(/\.[^.]+$/u, "").slice(0, 200));
    },
  });

  const runPreview = useMutation({
    mutationFn: async () => {
      checkContext();
      if (!file) throw new Error("Selecione um arquivo PDF histórico.");
      if (file.accessEpoch !== hub.http.accessEpoch())
        throw new Error("O contexto de acesso mudou. Selecione o arquivo novamente.");
      return imports.previewHistoricalPdfImport({
        patientId: patient.id,
        consultationId: encounter?.id ?? null,
        title: title.trim(),
        fileName: file.fileName,
        originLabel: originLabel.trim(),
        sizeBytes: file.sizeBytes,
        contentBase64: file.contentBase64,
      });
    },
    onSuccess: (data) => {
      setPreview(data);
      setConfirmed(false);
      setRequestId(hub.newRequestId());
    },
  });

  const commit = useMutation({
    mutationFn: async () => {
      checkContext();
      if (!preview || !file) throw new Error("Gere a pré-visualização antes de confirmar.");
      if (file.accessEpoch !== hub.http.accessEpoch())
        throw new Error("O contexto de acesso mudou. Selecione o arquivo novamente.");
      return imports.commitHistoricalPdfImport({
        requestId,
        expectedPreviewDigest: preview.previewDigest,
        expectedPatientHead: preview.patient.patientHead,
        confirmIdentityAndPendingVerification: true,
        patientId: patient.id,
        consultationId: encounter?.id ?? null,
        title: preview.title,
        fileName: preview.fileName,
        originLabel: preview.originLabel,
        sizeBytes: preview.sizeBytes,
        contentBase64: file.contentBase64,
      });
    },
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "documents"] });
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "timeline"] });
      close();
    },
  });

  const busy = choose.isPending || runPreview.isPending || commit.isPending;

  return (
    <Dialog
      title="Importar PDF histórico externo"
      subtitle={patient.fullName}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <Message muted>
        O PDF histórico é preservado byte a byte com verificação externa pendente e nunca é
        interpretado como assinatura digital validada ou ato clínico emitido.
      </Message>
      <Action
        secondary
        icon="file-text"
        label={choose.isPending ? "Lendo arquivo…" : file ? "Trocar PDF" : "Escolher PDF"}
        loading={choose.isPending}
        disabled={busy}
        onPress={() => choose.mutate()}
      />
      {file ? <Message>{`${file.fileName} · ${fileSize(file.sizeBytes)}`}</Message> : null}
      <Field
        label="Título do documento histórico"
        value={title}
        maxLength={200}
        editable={!busy}
        onChangeText={(value) => {
          setTitle(value);
          setPreview(null);
        }}
      />
      <Field
        label="Origem / procedência"
        value={originLabel}
        maxLength={200}
        editable={!busy}
        onChangeText={(value) => {
          setOriginLabel(value);
          setPreview(null);
        }}
      />
      {choose.error ? <Message error>{formatUserError(choose.error)}</Message> : null}
      {runPreview.error ? <Message error>{formatUserError(runPreview.error)}</Message> : null}
      {commit.error ? <Message error>{formatUserError(commit.error)}</Message> : null}
      {!preview ? (
        <Action
          label={runPreview.isPending ? "Validando PDF…" : "Pré-visualizar importação"}
          loading={runPreview.isPending}
          disabled={busy || !file || title.trim().length < 2 || originLabel.trim().length < 2}
          onPress={() => runPreview.mutate()}
        />
      ) : (
        <>
          <Banner tone="warning">
            {`Paciente confirmado: ${preview.patient.fullName} · CPF ${preview.patient.cpfMasked}\nSHA-256: ${preview.sha256}\n${preview.verificationNotice}`}
          </Banner>
          {preview.duplicateDocumentId ? (
            <Message error>Este PDF (mesmo SHA-256) já está preservado neste prontuário.</Message>
          ) : (
            <>
              <SwitchRow
                label="Confirmo identidade, procedência e verificação pendente"
                description="O original externo será preservado sem alteração."
                value={confirmed}
                disabled={busy}
                onValueChange={setConfirmed}
              />
              <Action
                label={commit.isPending ? "Importando…" : "Confirmar importação histórica"}
                loading={commit.isPending}
                disabled={!confirmed || busy}
                onPress={() => commit.mutate()}
              />
              <Action
                secondary
                label="Refazer prévia"
                disabled={busy}
                onPress={() => {
                  setPreview(null);
                  setConfirmed(false);
                  runPreview.reset();
                  commit.reset();
                }}
              />
            </>
          )}
        </>
      )}
      <Action secondary label="Cancelar" disabled={busy} onPress={close} />
    </Dialog>
  );
}

function HistoricalPdfReassociateDialog({
  hub,
  patient,
  document,
  assertEncounterCurrent,
  close,
}: PatientPanelProps & { document: PatientDocument; close: () => void }) {
  const queries = useQueryClient();
  const imports = createImportOperations(hub.origin, hub.http);
  const [search, setSearch] = useState("");
  const [targetPatientId, setTargetPatientId] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<HistoricalPdfReassociatePreviewOutput | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [requestId, setRequestId] = useState(() => hub.newRequestId());

  const patients = useQuery({
    queryKey: ["historical-pdf-reassociate-patients", search.trim()],
    queryFn: () => hub.patients.listPatients(search.trim()),
  });
  const candidates = (patients.data?.patients ?? []).filter((item) => item.id !== patient.id);

  const checkContext = () => {
    if (!assertEncounterCurrent) throw new Error("O contexto do atendimento não está disponível.");
    assertEncounterCurrent();
  };

  const resetPreview = () => {
    setPreview(null);
    setConfirmed(false);
    runPreview.reset();
    commit.reset();
  };

  const runPreview = useMutation({
    mutationFn: async () => {
      checkContext();
      return imports.previewHistoricalPdfReassociation(document.id, {
        targetPatientId,
        reason: reason.trim(),
      });
    },
    onSuccess: (data) => {
      setPreview(data);
      setConfirmed(false);
      setRequestId(hub.newRequestId());
    },
  });

  const commit = useMutation({
    mutationFn: async () => {
      checkContext();
      if (!preview) throw new Error("Gere a pré-visualização antes de reassociar.");
      return imports.commitHistoricalPdfReassociation(document.id, {
        requestId,
        targetPatientId: preview.targetPatient.patientId,
        expectedDocumentHead: preview.documentHead,
        expectedSourcePatientHead: preview.sourcePatient.patientHead,
        expectedTargetPatientHead: preview.targetPatient.patientHead,
        expectedPreviewDigest: preview.previewDigest,
        reason: preview.reason,
        confirmIdentityChange: true,
      });
    },
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "documents"] });
      await queries.invalidateQueries({ queryKey: ["chart", patient.id, "timeline"] });
      if (preview) {
        await queries.invalidateQueries({
          queryKey: ["chart", preview.targetPatient.patientId, "documents"],
        });
      }
      close();
    },
  });

  const busy = runPreview.isPending || commit.isPending;

  return (
    <Dialog
      title="Reassociar PDF histórico"
      subtitle={document.title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <Field
        label="Buscar paciente de destino"
        value={search}
        editable={!busy}
        onChangeText={setSearch}
      />
      <SelectField
        label="Paciente de destino"
        value={targetPatientId}
        disabled={busy}
        options={candidates.map(
          (item) => [item.id, `${item.fullName} · Nasc. ${item.dateOfBirth}`] as const,
        )}
        onChange={(value) => {
          setTargetPatientId(value);
          resetPreview();
        }}
      />
      <Field
        label="Motivo da reassociação"
        value={reason}
        maxLength={500}
        editable={!busy}
        onChangeText={(value) => {
          setReason(value);
          resetPreview();
        }}
      />
      {runPreview.error ? <Message error>{formatUserError(runPreview.error)}</Message> : null}
      {commit.error ? <Message error>{formatUserError(commit.error)}</Message> : null}
      {!preview ? (
        <Action
          label={runPreview.isPending ? "Validando…" : "Pré-visualizar reassociação"}
          loading={runPreview.isPending}
          disabled={busy || !targetPatientId || reason.trim().length < 5}
          onPress={() => runPreview.mutate()}
        />
      ) : (
        <>
          <Banner tone="warning">
            {`Origem: ${preview.sourcePatient.fullName} (Nasc. ${preview.sourcePatient.dateOfBirth} · CPF ${preview.sourcePatient.cpfMasked})\nDestino: ${preview.targetPatient.fullName} (Nasc. ${preview.targetPatient.dateOfBirth} · CPF ${preview.targetPatient.cpfMasked})`}
          </Banner>
          {preview.duplicateInTargetDocumentId ? (
            <Message error>O prontuário de destino já possui este mesmo PDF histórico.</Message>
          ) : (
            <>
              <SwitchRow
                label="Confirmo a reassociação e o bloqueio no prontuário atual"
                description="O arquivo será vinculado ao paciente de destino com verificação pendente."
                value={confirmed}
                disabled={busy}
                onValueChange={setConfirmed}
              />
              <Action
                label={commit.isPending ? "Reassociando…" : "Confirmar reassociação"}
                loading={commit.isPending}
                disabled={!confirmed || busy}
                onPress={() => commit.mutate()}
              />
              <Action secondary label="Refazer prévia" disabled={busy} onPress={resetPreview} />
            </>
          )}
        </>
      )}
      <Action secondary label="Cancelar" disabled={busy} onPress={close} />
    </Dialog>
  );
}

export function PatientDocumentsPanel(props: PatientPanelProps) {
  const { hub, patient, canWrite } = props;
  const [adding, setAdding] = useState(false);
  const [importingHistorical, setImportingHistorical] = useState(false);
  const [reassociating, setReassociating] = useState<PatientDocument>();
  const [selected, setSelected] = useState<PatientDocument>();
  const documents = useQuery({
    queryKey: ["chart", patient.id, "documents"],
    queryFn: () => hub.documents.listPatientDocuments(patient.id),
  });
  return (
    <Section title="Documentos do paciente">
      {canWrite && documents.data && documents.data.patientDocuments.length > 0 && (
        <>
          <Action icon="file-text" label="Anexar documento" onPress={() => setAdding(true)} />
          <Action
            secondary
            icon="file-text"
            label="Importar PDF histórico externo"
            onPress={() => setImportingHistorical(true)}
          />
        </>
      )}
      {documents.isPending && <Skeleton format="list" rows={2} />}
      {documents.error && (
        <>
          <Message error>{documents.error.message}</Message>
          <Action
            secondary
            label="Tentar novamente"
            onPress={() => {
              void documents.refetch();
            }}
          />
        </>
      )}
      {documents.data?.patientDocuments.length === 0 && (
        <EmptyState
          title="Nenhum documento arquivado"
          action={
            canWrite ? (
              <>
                <Action
                  size="sm"
                  icon="file-text"
                  label="Anexar documento"
                  onPress={() => setAdding(true)}
                />
                <Action
                  size="sm"
                  secondary
                  icon="file-text"
                  label="Importar PDF histórico externo"
                  onPress={() => setImportingHistorical(true)}
                />
              </>
            ) : undefined
          }
        >
          Laudos, resultados e outros anexos ficarão disponíveis aqui.
        </EmptyState>
      )}
      {documents.data?.patientDocuments
        .filter((item) => item.patientId === patient.id)
        .map((item) => (
          <Section
            key={item.id}
            title={item.title}
            accessibilityLabel={"Salvar ou abrir uma cópia de " + item.title}
            onPress={
              item.historicalExternalPdf?.supersededBy || documentExportProblem(item.sizeBytes)
                ? undefined
                : () => setSelected(item)
            }
          >
            <Message
              muted
            >{`${documentTypes.find(([value]) => value === item.documentType)?.[1] ?? "Documento"} · ${fileSize(item.sizeBytes)} · ${new Date(item.createdAt).toLocaleDateString("pt-BR")}`}</Message>
            {item.signedPdf && (
              <Message>
                {item.signedPdf.provider === "serpro"
                  ? "Assinatura destacada (PDF + P7S)"
                  : "PDF assinado · ICP-Brasil (PAdES)"}
              </Message>
            )}
            {item.historicalExternalPdf && (
              <>
                <Message>
                  {item.historicalExternalPdf.supersededBy
                    ? `PDF histórico reassociado para outro prontuário (${item.historicalExternalPdf.originLabel})`
                    : `PDF histórico externo · Verificação pendente (${item.historicalExternalPdf.originLabel})`}
                </Message>
                {item.historicalExternalPdf.reassociatedFrom ? (
                  <Message muted>
                    {`Reassociado de outro prontuário em ${new Date(item.historicalExternalPdf.reassociatedFrom.reassociatedAt).toLocaleDateString("pt-BR")}: ${item.historicalExternalPdf.reassociatedFrom.reason}`}
                  </Message>
                ) : null}
                {canWrite && !item.historicalExternalPdf.supersededBy ? (
                  <Action
                    size="sm"
                    secondary
                    label="Reassociar para outro prontuário"
                    onPress={() => setReassociating(item)}
                  />
                ) : null}
              </>
            )}
            <Message>{item.fileName}</Message>
            {item.resultText && <Message>{item.resultText}</Message>}
            {item.notes && <Message muted>{item.notes}</Message>}
            {documentExportProblem(item.sizeBytes) ? (
              <Message>{documentExportProblem(item.sizeBytes)}</Message>
            ) : null}
          </Section>
        ))}
      {adding && canWrite && <DocumentUpload {...props} close={() => setAdding(false)} />}
      {importingHistorical && canWrite && (
        <HistoricalPdfImportDialog {...props} close={() => setImportingHistorical(false)} />
      )}
      {reassociating && canWrite && (
        <HistoricalPdfReassociateDialog
          {...props}
          document={reassociating}
          close={() => setReassociating(undefined)}
        />
      )}
      {selected && (
        <DocumentDownload
          hub={hub}
          patient={patient}
          document={selected}
          close={() => setSelected(undefined)}
        />
      )}
    </Section>
  );
}
