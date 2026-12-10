import { NativeModules } from "react-native";
import { Schema } from "effect";
import { OcrMediaType, ocrMaxBytes, ocrMediaTypes } from "@medsuite/contracts/ai/ocr";
import {
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
} from "@medsuite/contracts/patient-document";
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
