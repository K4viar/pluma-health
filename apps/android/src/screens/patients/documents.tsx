import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { useState } from "react";
import type {
  PatientDocument,
  CreatePatientDocumentInput,
} from "@pluma/contracts/patient-document";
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

export function PatientDocumentsPanel(props: PatientPanelProps) {
  const { hub, patient, canWrite } = props;
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<PatientDocument>();
  const documents = useQuery({
    queryKey: ["chart", patient.id, "documents"],
    queryFn: () => hub.documents.listPatientDocuments(patient.id),
  });
  return (
    <Section title="Documentos do paciente">
      {canWrite && documents.data && documents.data.patientDocuments.length > 0 && (
        <Action icon="file-text" label="Anexar documento" onPress={() => setAdding(true)} />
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
              <Action
                size="sm"
                icon="file-text"
                label="Anexar documento"
                onPress={() => setAdding(true)}
              />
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
            onPress={documentExportProblem(item.sizeBytes) ? undefined : () => setSelected(item)}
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
            <Message>{item.fileName}</Message>
            {item.resultText && <Message>{item.resultText}</Message>}
            {item.notes && <Message muted>{item.notes}</Message>}
            {documentExportProblem(item.sizeBytes) ? (
              <Message>{documentExportProblem(item.sizeBytes)}</Message>
            ) : null}
          </Section>
        ))}
      {adding && canWrite && <DocumentUpload {...props} close={() => setAdding(false)} />}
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
