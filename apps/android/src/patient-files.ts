import { NativeModules } from "react-native";
import { Schema } from "effect";
import { OcrMediaType, ocrMaxBytes, ocrMediaTypes } from "@pluma/contracts/ai/ocr";
import {
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
  type PatientDocument,
} from "@pluma/contracts/patient-document";
type FileAccess = {
  http: { accessEpoch: () => number | null };
  fileTransferDeadline: () => number;
};

const selectedFileSchema = Schema.Struct({
  fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  mimeType: Schema.String,
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  contentBase64: Schema.String.check(Schema.isMinLength(1)),
});

const knowledgeTextSchema = Schema.Struct({
  fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  mimeType: Schema.String,
  contentText: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500_000)),
});

export type SelectedPatientFile = typeof selectedFileSchema.Type & { accessEpoch: number };

const nativeFiles: {
  chooseInput(types: string[], maximumBytes: number, deadline: number): Promise<unknown>;
  chooseKnowledgeInput(deadline: number): Promise<unknown>;
  saveOutput(
    fileName: string,
    mime: string,
    data: string,
    base64: boolean,
    openWhenSaved: boolean,
    deadline: number,
  ): Promise<boolean | null>;
  cancel(): boolean;
} = NativeModules.PlumaPatientFiles;

export function cancelPatientFiles() {
  nativeFiles.cancel();
}

function checkAccess(hub: FileAccess, expected: number | null): asserts expected is number {
  if (expected === null || hub.http.accessEpoch() !== expected)
    throw new Error("O contexto de acesso mudou. Reabra o arquivo após entrar novamente.");
}

function checkDeadline(deadline: number) {
  if (!Number.isFinite(deadline) || deadline < 0 || (deadline > 0 && Date.now() >= deadline))
    throw new Error("O acesso expirou. Entre novamente antes de transferir o arquivo.");
}

export async function choosePatientFile(hub: FileAccess): Promise<SelectedPatientFile | null> {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const result = await nativeFiles.chooseInput(
    Object.keys(patientDocumentFileFormats),
    maxPatientDocumentBytes,
    deadline,
  );
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  return result === null
    ? null
    : { ...Schema.decodeUnknownSync(selectedFileSchema)(result), accessEpoch: epoch };
}

const knowledgeScanSchema = selectedFileSchema.pipe(
  Schema.fieldsAssign({ mimeType: Schema.Literal("application/pdf") }),
);

export async function chooseLabReport(hub: FileAccess) {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const result = await nativeFiles.chooseInput([...ocrMediaTypes], ocrMaxBytes, deadline);
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  if (result === null) return null;
  const { mimeType, contentBase64 } = Schema.decodeUnknownSync(selectedFileSchema)(result);
  const mediaType = Schema.decodeUnknownSync(OcrMediaType)(mimeType);
  return { mediaType, contentBase64 };
}

export async function chooseKnowledgeFile(hub: FileAccess) {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const result = await nativeFiles.chooseKnowledgeInput(deadline);
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  return result === null
    ? null
    : Schema.decodeUnknownSync(Schema.Union([knowledgeTextSchema, knowledgeScanSchema]))(result);
}

export async function savePatientFile(
  hub: FileAccess,
  file: {
    fileName: string;
    mimeType: string;
    content: string;
    base64?: boolean;
    openWhenSaved?: boolean;
  },
  epoch: number | null,
) {
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const saved = await nativeFiles.saveOutput(
    file.fileName,
    file.mimeType,
    file.content,
    file.base64 ?? false,
    file.openWhenSaved ?? false,
    deadline,
  );
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  return saved === true;
}

// PatientFiles.saveOutput accepts at most 64 Mi characters on the native bridge.
// Three source bytes produce four Base64 characters; do not hydrate a file we cannot save.
const maxDocumentExportBytes = 48 * 1024 * 1024;
export function documentExportProblem(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    return "O tamanho do documento é inválido. Atualize o prontuário antes de salvar.";
  if (bytes > maxDocumentExportBytes)
    return "Este arquivo ultrapassa o limite de 48 MiB do aplicativo Android. No navegador ou computador, entre no Pluma do mesmo servidor. Em Pacientes, abra o prontuário → Exames → Arquivos e baixe o original. Para gravações, escolha “Baixar arquivo”.";
  return null;
}

export async function saveSelectedPatientDocument(
  hub: FileAccess & { documents: Pick<import("./hub").Hub["documents"], "getPatientDocument"> },
  patientId: string,
  selected: Pick<PatientDocument, "id" | "patientId" | "sizeBytes" | "signedPdf">,
  openWhenSaved: boolean,
) {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  checkDeadline(hub.fileTransferDeadline());
  const unavailable = "Este documento não está disponível neste prontuário.";
  if (selected.patientId !== patientId) throw new Error(unavailable);
  const problem = documentExportProblem(selected.sizeBytes);
  if (problem) throw new Error(problem);
  const { patientDocument: current } = await hub.documents.getPatientDocument(selected.id);
  if (current.id !== selected.id || current.patientId !== patientId) throw new Error(unavailable);
  if (current.signedPdf?.sha256 !== selected.signedPdf?.sha256)
    throw new Error("O PDF assinado não corresponde ao arquivo selecionado.");
  if (
    current.sizeBytes !== selected.sizeBytes ||
    current.contentBase64.length !== 4 * Math.ceil(current.sizeBytes / 3)
  )
    throw new Error("O tamanho do arquivo não corresponde ao documento selecionado.");
  return savePatientFile(
    hub,
    {
      fileName: current.fileName,
      mimeType: current.mimeType,
      content: current.contentBase64,
      base64: true,
      openWhenSaved,
    },
    epoch,
  );
}

// The server verifies the archived bytes against signedPdf.sha256 before hydration.
// Check the returned identity and digest against the independently selected archive.
export async function saveArchivedSignedPdf(
  hub: import("./hub").Hub,
  patientId: string,
  documentId: string,
  sha256: string,
  openWhenSaved = false,
) {
  const epoch = hub.http.accessEpoch();
  const { patientDocument: doc } = await hub.documents.getPatientDocument(documentId);
  if (
    doc.id !== documentId ||
    doc.patientId !== patientId ||
    doc.signedPdf?.sha256 !== sha256 ||
    doc.mimeType !== "application/pdf"
  )
    throw new Error("Não foi possível confirmar o PDF assinado.");
  return savePatientFile(
    hub,
    {
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      content: doc.contentBase64,
      base64: true,
      openWhenSaved,
    },
    epoch,
  );
}
