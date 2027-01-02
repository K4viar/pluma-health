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
  saveVerifiedOutput(
    fileName: string,
    mime: string,
    content: string,
    sha256: string,
    sizeBytes: number,
    openWhenSaved: boolean,
    deadline: number,
  ): Promise<boolean | null>;
  verifyOutput(
    content: string,
    sha256: string,
    sizeBytes: number,
    deadline: number,
  ): Promise<boolean>;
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

const maxPatientImportBytes = 2 * 1024 * 1024;
const patientImportMimeTypes = [
  "text/csv",
  "text/comma-separated-values",
  "application/csv",
  "application/json",
  "text/plain",
];

function decodeBase64Utf8(contentBase64: string): string {
  const binary = globalThis.atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      "O arquivo precisa estar codificado em UTF-8. Salve uma cópia nessa codificação e tente novamente.",
    );
  } finally {
    bytes.fill(0);
  }
}

export async function choosePatientImportFile(hub: FileAccess) {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const result = await nativeFiles.chooseInput(
    patientImportMimeTypes,
    maxPatientImportBytes,
    deadline,
  );
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  if (result === null) return null;
  const file = Schema.decodeUnknownSync(selectedFileSchema)(result);
  if (file.sizeBytes > maxPatientImportBytes)
    throw new Error("O arquivo excede o limite de 2 MB para importação.");
  const contentText = decodeBase64Utf8(file.contentBase64);
  if (!contentText.trim() || contentText.length > maxPatientImportBytes)
    throw new Error("O arquivo de importação está vazio ou excede o limite de 2 MB.");
  return {
    fileName: file.fileName,
    mimeType: file.mimeType,
    contentText,
    contentBase64: file.contentBase64,
  };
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

export async function saveSigningPreview(
  hub: FileAccess,
  preview: { pdfBase64: string; previewSha256: string; sizeBytes: number },
  expectedSha256: string,
  epoch: number | null,
) {
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  if (
    preview.previewSha256 !== expectedSha256 ||
    documentExportProblem(preview.sizeBytes) ||
    preview.pdfBase64.length !== 4 * Math.ceil(preview.sizeBytes / 3)
  )
    throw new Error("A prévia não corresponde à revisão selecionada.");
  if (
    !(await nativeFiles.verifyOutput(
      preview.pdfBase64,
      expectedSha256,
      preview.sizeBytes,
      deadline,
    ))
  )
    throw new Error("A prévia não corresponde à revisão selecionada.");
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  const saved = await nativeFiles.saveVerifiedOutput(
    "revisar.pdf",
    "application/pdf",
    preview.pdfBase64,
    expectedSha256,
    preview.sizeBytes,
    true,
    deadline,
  );
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  return saved === true;
}

type DocumentFileHub = FileAccess & {
  documents: Pick<import("./hub").Hub["documents"], "getPatientDocument">;
};

function requireFile(doc: PatientDocument, patientId: string, id: string, bytes?: number) {
  if (doc.id !== id || doc.patientId !== patientId)
    throw new Error("Este documento não está disponível neste prontuário.");
  const problem = documentExportProblem(doc.sizeBytes);
  if (problem) throw new Error(problem);
  if (
    (bytes !== undefined && doc.sizeBytes !== bytes) ||
    doc.contentBase64.length !== 4 * Math.ceil(doc.sizeBytes / 3)
  )
    throw new Error("O tamanho do arquivo não corresponde ao documento selecionado.");
}

type PartialOriginal = {
  status: "pdf_only";
  documentId: string;
  pdfSha256: string;
  signatureSha256: string;
  epoch: number;
};
export type OriginalExportResult = boolean | PartialOriginal;

async function saveVerifiedArchive(
  hub: DocumentFileHub,
  doc: PatientDocument,
  sha256: string,
  epoch: number,
  open: boolean,
) {
  checkAccess(hub, epoch);
  const deadline = hub.fileTransferDeadline();
  checkDeadline(deadline);
  const saved = await nativeFiles.saveVerifiedOutput(
    doc.fileName,
    doc.mimeType,
    doc.contentBase64,
    sha256,
    doc.sizeBytes,
    open,
    deadline,
  );
  checkAccess(hub, epoch);
  checkDeadline(deadline);
  return saved === true;
}

async function exportSigned(
  hub: DocumentFileHub,
  doc: PatientDocument,
  expectedSha256: string,
  epoch: number,
  openWhenSaved: boolean,
  resume?: PartialOriginal,
): Promise<OriginalExportResult> {
  const signed = doc.signedPdf;
  if (!signed || signed.sha256 !== expectedSha256 || doc.mimeType !== "application/pdf")
    throw new Error("O PDF assinado não corresponde ao arquivo selecionado.");
  if (!signed.detachedSignatureDocumentId) {
    if (resume) throw new Error("O par selecionado mudou.");
    const deadline = hub.fileTransferDeadline();
    checkAccess(hub, epoch);
    checkDeadline(deadline);
    if (
      !(await nativeFiles.verifyOutput(doc.contentBase64, expectedSha256, doc.sizeBytes, deadline))
    )
      throw new Error("O arquivo não corresponde ao original arquivado.");
    return saveVerifiedArchive(hub, doc, expectedSha256, epoch, openWhenSaved);
  }
  const pair = signed.detachedSignature;
  if (!pair || pair.id !== signed.detachedSignatureDocumentId)
    throw new Error(
      "Par histórico sem vínculo criptográfico confirmado. Consulte o arquivo histórico no navegador.",
    );
  if (
    resume &&
    (resume.documentId !== doc.id ||
      resume.pdfSha256 !== expectedSha256 ||
      resume.signatureSha256 !== pair.sha256 ||
      resume.epoch !== epoch)
  )
    throw new Error("O par selecionado mudou. Confira os arquivos novamente.");
  const { patientDocument: signature } = await hub.documents.getPatientDocument(pair.id);
  requireFile(signature, doc.patientId, pair.id, pair.sizeBytes);
  if (
    signature.consultationId !== doc.consultationId ||
    signature.mimeType !== pair.mimeType ||
    signature.signedPdf ||
    signature.id === doc.id
  )
    throw new Error("O P7S não corresponde ao PDF selecionado.");
  const deadline = hub.fileTransferDeadline();
  // Preflight both byte streams before any copy can leave the vault.
  const verifyArtifact = async (file: PatientDocument, hash: string) => {
    checkAccess(hub, epoch);
    checkDeadline(deadline);
    if (!(await nativeFiles.verifyOutput(file.contentBase64, hash, file.sizeBytes, deadline)))
      throw new Error("O arquivo não corresponde ao original arquivado.");
  };
  await verifyArtifact(doc, expectedSha256);
  await verifyArtifact(signature, pair.sha256);
  if (!resume && !(await saveVerifiedArchive(hub, doc, expectedSha256, epoch, false))) return false;
  const partial = {
    status: "pdf_only" as const,
    documentId: doc.id,
    pdfSha256: expectedSha256,
    signatureSha256: pair.sha256,
    epoch,
  };
  try {
    if (await saveVerifiedArchive(hub, signature, pair.sha256, epoch, false)) return true;
  } catch {
    // A plaintext copy cannot be recalled if the second chooser failed or access was revoked.
    return partial;
  }
  return partial;
}

export async function saveSelectedPatientDocument(
  hub: DocumentFileHub,
  patientId: string,
  selected: Pick<PatientDocument, "id" | "patientId" | "sizeBytes" | "signedPdf">,
  openWhenSaved: boolean,
  resume?: PartialOriginal,
): Promise<OriginalExportResult> {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  checkDeadline(hub.fileTransferDeadline());
  if (selected.patientId !== patientId)
    throw new Error("Este documento não está disponível neste prontuário.");
  const problem = documentExportProblem(selected.sizeBytes);
  if (problem) throw new Error(problem);
  const { patientDocument: current } = await hub.documents.getPatientDocument(selected.id);
  if (current.historicalExternalPdf?.supersededBy)
    throw new Error(
      "Este PDF histórico foi reassociado para outro prontuário e não pode ser baixado por este registro.",
    );
  requireFile(current, patientId, selected.id, selected.sizeBytes);
  if (
    current.signedPdf?.sha256 !== selected.signedPdf?.sha256 ||
    current.signedPdf?.sourceHead !== selected.signedPdf?.sourceHead ||
    current.signedPdf?.detachedSignature?.sha256 !==
      selected.signedPdf?.detachedSignature?.sha256 ||
    current.signedPdf?.detachedSignatureDocumentId !==
      selected.signedPdf?.detachedSignatureDocumentId
  )
    throw new Error("O PDF assinado não corresponde ao arquivo selecionado.");
  if (selected.signedPdf)
    return exportSigned(hub, current, selected.signedPdf.sha256, epoch, openWhenSaved, resume);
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

export async function saveArchivedSignedPdf(
  hub: DocumentFileHub,
  patientId: string,
  documentId: string,
  sha256: string,
  openWhenSaved = false,
  resume?: PartialOriginal,
): Promise<OriginalExportResult> {
  const epoch = hub.http.accessEpoch();
  checkAccess(hub, epoch);
  checkDeadline(hub.fileTransferDeadline());
  const { patientDocument: doc } = await hub.documents.getPatientDocument(documentId);
  requireFile(doc, patientId, documentId);
  return exportSigned(hub, doc, sha256, epoch, openWhenSaved, resume);
}
