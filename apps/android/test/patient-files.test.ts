import { expect, test } from "bun:test";
import { patientFilePicker } from "./native-modules";

let saveCalls = 0;
const { choosePatientFile, chooseKnowledgeFile, savePatientFile } =
  await import("../src/patient-files");
const output = { fileName: "sintetico.txt", mimeType: "text/plain", content: "Dados sintéticos" };
const sha = (bytes: string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const selection = {
  fileName: "sintetico.txt",
  mimeType: "text/plain",
  sizeBytes: 3,
  contentBase64: "YWJj",
};
const noTimeout = { fileTransferDeadline: () => 0 };

test("cancelled SAF input and output keep the action uncommitted", async () => {
  patientFilePicker.choose = async () => null;
  patientFilePicker.save = async () => null;
  const hub = { ...noTimeout, http: { accessEpoch: () => 1 } };
  expect(await choosePatientFile(hub)).toBeNull();
  expect(await chooseKnowledgeFile(hub)).toBeNull();
  expect(await savePatientFile(hub, output, 1)).toBe(false);
});

test("a picker response from the previous access epoch never reaches the form", async () => {
  let epoch = 1;
  const pending = Promise.withResolvers<unknown>();
  patientFilePicker.choose = () => pending.promise;
  const result = choosePatientFile({ ...noTimeout, http: { accessEpoch: () => epoch } });
  epoch = 2;
  pending.resolve(selection);
  await expect(result).rejects.toThrow("contexto de acesso mudou");
});

test("an export authorized in the previous epoch cannot open a native save dialog", async () => {
  saveCalls = 0;
  patientFilePicker.save = async () => {
    saveCalls++;
    return true;
  };
  await expect(
    savePatientFile({ ...noTimeout, http: { accessEpoch: () => 2 } }, output, 1),
  ).rejects.toThrow("contexto de acesso mudou");
  expect(saveCalls).toBe(0);
});

test("a save completing after access loss does not report success", async () => {
  let epoch: number | null = 3;
  const pending = Promise.withResolvers<boolean | null>();
  patientFilePicker.save = () => pending.promise;
  const result = savePatientFile({ ...noTimeout, http: { accessEpoch: () => epoch } }, output, 3);
  epoch = null;
  pending.resolve(true);
  await expect(result).rejects.toThrow("contexto de acesso mudou");
});

test("valid native selections carry their access epoch and oversized responses are rejected", async () => {
  const hub = { ...noTimeout, http: { accessEpoch: () => 4 } };
  patientFilePicker.choose = async () => selection;
  expect(await choosePatientFile(hub)).toEqual({ ...selection, accessEpoch: 4 });
  patientFilePicker.choose = async () => ({ ...selection, sizeBytes: 10 * 1024 * 1024 + 1 });
  await expect(choosePatientFile(hub)).rejects.toThrow();
});

test("expired or invalid deadlines block native file requests before a picker can open", async () => {
  saveCalls = 0;
  const expired = { http: { accessEpoch: () => 1 }, fileTransferDeadline: () => Date.now() - 1000 };
  await expect(choosePatientFile(expired)).rejects.toThrow("acesso expirou");
  await expect(chooseKnowledgeFile(expired)).rejects.toThrow("acesso expirou");
  await expect(savePatientFile(expired, output, 1)).rejects.toThrow("acesso expirou");
  expect(saveCalls).toBe(0);
  await expect(
    choosePatientFile({ ...expired, fileTransferDeadline: () => Number.NaN }),
  ).rejects.toThrow("acesso expirou");
});

const { documentExportProblem, saveSelectedPatientDocument } = await import("../src/patient-files");
const archive = {
  id: "file",
  patientId: "synthetic",
  consultationId: null,
  documentType: "other" as const,
  title: "Sintético",
  ...selection,
  resultText: "",
  notes: "",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  createdByUserId: "tester",
};

test("the exact native Base64 limit is accepted; a 30-minute PCM WAV never triggers hydration or SAF", async () => {
  const cap = 48 * 1024 * 1024;
  expect(documentExportProblem(cap)).toBeNull();
  expect(documentExportProblem(cap - 1)).toBeNull();
  expect(documentExportProblem(cap + 1)).toContain("48 MiB");
  const tooBig = { ...archive, sizeBytes: 44 + 30 * 60 * 16_000 * 2 };
  let requests = 0,
    writes = 0;
  const hub = {
    ...noTimeout,
    http: { accessEpoch: () => 1 },
    documents: {
      getPatientDocument: async () => {
        requests++;
        return { patientDocument: archive };
      },
    },
  };
  patientFilePicker.save = async () => {
    writes++;
    return true;
  };
  await expect(saveSelectedPatientDocument(hub, archive.patientId, tooBig, false)).rejects.toThrow(
    "48 MiB",
  );
  expect(requests).toBe(0);
  expect(writes).toBe(0);
});

test("small archive export still checks the patient, document, size and access epoch before writing", async () => {
  let current = archive,
    epoch: number | null = 2,
    revoke = false,
    writes = 0;
  const hub = {
    ...noTimeout,
    http: { accessEpoch: () => epoch },
    documents: {
      getPatientDocument: async () => {
        if (revoke) epoch = null;
        return { patientDocument: current };
      },
    },
  };
  patientFilePicker.save = async () => {
    writes++;
    return true;
  };
  for (const changed of [
    { ...archive, patientId: "different" },
    { ...archive, id: "other" },
    { ...archive, sizeBytes: 4 },
    { ...archive, contentBase64: "" },
  ]) {
    current = changed;
    await expect(
      saveSelectedPatientDocument(hub, archive.patientId, archive, false),
    ).rejects.toThrow();
  }
  current = archive;
  revoke = true;
  await expect(saveSelectedPatientDocument(hub, archive.patientId, archive, false)).rejects.toThrow(
    "contexto de acesso mudou",
  );
  expect(writes).toBe(0);
  revoke = false;
  epoch = 3;
  expect(await saveSelectedPatientDocument(hub, archive.patientId, archive, false)).toBe(true);
  expect(writes).toBe(1);
});

test("a signed archive must still match the selected digest before passing original bytes and consent to SAF", async () => {
  const sha256 = new Bun.CryptoHasher("sha256").update("%PDF").digest("hex");
  const signature = {
    provider: "a1",
    policyOid: "2.16.76.1.7.1.1.2.3",
    sourceKind: "consultation",
    sourceId: "synthetic-source",
    sourceHead: "A".repeat(43),
    patientHead: "B".repeat(43),
    sha256,
    contentSha256: sha256,
    certificateSha256: "c".repeat(64),
    evidenceDocumentId: "evidence",
    signerUserId: "tester",
    verifiedAt: "2026-01-01T00:00:00Z",
  } as const;
  const signed = {
    ...archive,
    fileName: "sintetico.pdf",
    mimeType: "application/pdf",
    signedPdf: signature,
    sizeBytes: 4,
    contentBase64: "JVBERg==",
  };
  let digest = "d".repeat(64);
  const deadline = Date.now() + 60_000;
  const hub = {
    fileTransferDeadline: () => deadline,
    http: { accessEpoch: () => 1 },
    documents: {
      getPatientDocument: async () => ({
        patientDocument: { ...signed, signedPdf: { ...signature, sha256: digest } },
      }),
    },
  };
  const writes: unknown[][] = [];
  patientFilePicker.saveVerified = async (...args) => {
    writes.push(args);
    return true;
  };
  await expect(saveSelectedPatientDocument(hub, signed.patientId, signed, true)).rejects.toThrow(
    "não corresponde",
  );
  expect(writes).toEqual([]);
  digest = sha256;
  expect(await saveSelectedPatientDocument(hub, signed.patientId, signed, true)).toBe(true);
  expect(writes).toEqual([
    [
      signed.fileName,
      signed.mimeType,
      signed.contentBase64,
      sha256,
      signed.sizeBytes,
      true,
      deadline,
    ],
  ]);
});

test("a detached original verifies both bytes before SAF, and a cancelled second chooser reports an incomplete pair", async () => {
  const pdfBytes = "%PDF";
  const p7sBytes = "synthetic-cms";
  const signature = {
    ...archive,
    id: "p7s",
    fileName: "original.p7s",
    mimeType: "application/pkcs7-signature" as const,
    sizeBytes: p7sBytes.length,
    contentBase64: Buffer.from(p7sBytes).toString("base64"),
  };
  const document = {
    ...archive,
    id: "pdf",
    fileName: "original.pdf",
    mimeType: "application/pdf",
    sizeBytes: pdfBytes.length,
    contentBase64: Buffer.from(pdfBytes).toString("base64"),
    signedPdf: {
      provider: "serpro",
      policyOid: "2.16.76.1.7.1.1.2.3",
      sourceKind: "prescription",
      sourceId: "synthetic-source",
      sourceHead: "A".repeat(43),
      patientHead: "B".repeat(43),
      sha256: sha(pdfBytes),
      contentSha256: sha(pdfBytes),
      certificateSha256: "c".repeat(64),
      evidenceDocumentId: "evidence",
      signerUserId: "tester",
      verifiedAt: archive.createdAt,
      detachedSignatureDocumentId: signature.id,
      detachedSignature: {
        id: signature.id,
        sizeBytes: signature.sizeBytes,
        sha256: sha(p7sBytes),
        mimeType: signature.mimeType,
      },
    } as const,
  };
  let epoch = 1;
  let current = signature;
  const hub = {
    ...noTimeout,
    http: { accessEpoch: () => epoch },
    documents: {
      getPatientDocument: async (id: string) => ({
        patientDocument: id === document.id ? document : current,
      }),
    },
  };
  const writes: unknown[][] = [];
  let cancelSecond = true;
  patientFilePicker.saveVerified = async (...args) => {
    writes.push(args);
    return args[0] === document.fileName || !cancelSecond;
  };
  current = { ...signature, contentBase64: Buffer.alloc(signature.sizeBytes).toString("base64") };
  await expect(
    saveSelectedPatientDocument(hub, document.patientId, document, true),
  ).rejects.toThrow("original arquivado");
  expect(writes).toEqual([]);
  current = { ...signature, patientId: "wrong" };
  await expect(
    saveSelectedPatientDocument(hub, document.patientId, document, true),
  ).rejects.toThrow();
  expect(writes).toEqual([]);
  current = signature;
  const partial = await saveSelectedPatientDocument(hub, document.patientId, document, true);
  expect(partial).toMatchObject({ status: "pdf_only", documentId: document.id, epoch });
  expect(writes.map((args) => [args[0], args[2], args[3], args[5]])).toEqual([
    [document.fileName, document.contentBase64, sha(pdfBytes), false],
    [signature.fileName, signature.contentBase64, sha(p7sBytes), false],
  ]);
  if (typeof partial !== "object") throw new Error("Expected partial save");
  cancelSecond = false;
  writes.length = 0;
  expect(await saveSelectedPatientDocument(hub, document.patientId, document, true, partial)).toBe(
    true,
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]?.[0]).toBe(signature.fileName);
  epoch++;
  await expect(
    saveSelectedPatientDocument(hub, document.patientId, document, true, partial),
  ).rejects.toThrow("par selecionado mudou");
  expect(writes).toHaveLength(1);
});
