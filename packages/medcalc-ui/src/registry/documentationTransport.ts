import { Schema } from "effect";
import {
  preparedDocumentationMapSchema,
  type PreparedDocumentationMap,
} from "@pluma/medcalc-core/registry/documentationTypes";

const decodeDocumentationMap = Schema.decodeUnknownSync(preparedDocumentationMapSchema);

// Category documentation files are 17–110 KB and load only on intent; fetching
// and decoding directly avoids spawning and terminating a dedicated Web Worker
// (and shipping a separate Effect Schema worker bundle) for <1 ms of JSON parse.
export async function loadDocumentationCategory(url: string): Promise<PreparedDocumentationMap> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Falha ao carregar a documentação (HTTP ${response.status}).`);
  return decodeDocumentationMap(await response.json());
}
