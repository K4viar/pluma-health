import { expect, test } from "bun:test";
import { createDocumentOperations } from "../src/operations/documents";
import { createRpcClient } from "../src/rpc";

test("upload requests a receipt, including from hubs that still return the full archive", async () => {
  const id = crypto.randomUUID();
  const input = {
    requestId: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    title: "Synthetic",
    documentType: "report" as const,
    fileName: "test.txt",
    mimeType: "text/plain",
    sizeBytes: 1,
    contentBase64: "YQ==",
    notes: "",
    resultText: "",
  };
  const api = createRpcClient("https://hub.example.invalid", {
    fetch: async (url, init) => {
      expect(typeof url === "string" ? url : url instanceof URL ? url.href : url.url).toBe(
        "https://hub.example.invalid/api/patient-documents?response=receipt",
      );
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(JSON.stringify(input));
      return Response.json({ patientDocument: { ...input, id } });
    },
  });
  expect(await createDocumentOperations(api).uploadPatientDocument(input)).toEqual({
    patientDocument: { id, sizeBytes: 1 },
  });
});
