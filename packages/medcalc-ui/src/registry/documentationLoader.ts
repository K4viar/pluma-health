import type { CalculatorCategory, CalculatorMetadata, CalculatorTool } from "./contracts";
import {
  documentationKey,
  getInstrumentDocumentation,
} from "@pluma/medcalc-core/registry/documentation";
import type { PreparedDocumentationMap } from "@pluma/medcalc-core/registry/documentationTypes";
import { loadDocumentationCategory } from "./documentationTransport";

import config from "@pluma/medcalc-core/lean-engine/app.json";

type LoadCategory = (category: CalculatorCategory) => Promise<PreparedDocumentationMap>;

export function createDocumentationLoader(loadCategory: LoadCategory) {
  const cache = new Map<CalculatorCategory, Promise<PreparedDocumentationMap>>();
  return async (meta: CalculatorMetadata, tool?: CalculatorTool) => {
    const { category } = meta;
    let pending = cache.get(category);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loadCategory(category))
        .catch((error: unknown) => {
          cache.delete(category);
          throw error;
        });
      cache.set(category, pending);
    }
    const entries = await pending;
    const key = documentationKey(meta, tool);
    const entry = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (!entry) {
      if (cache.get(category) === pending) cache.delete(category);
      throw new Error(`Documentação publicada ausente para ${key} (${category}).`);
    }
    return getInstrumentDocumentation(meta, tool, entry);
  };
}

export const loadInstrumentDocumentation = createDocumentationLoader((category) => {
  const file = config.documentationByCategory[category];
  const url = new URL(
    `${import.meta.env?.BASE_URL ?? "/"}lean-engine/${file}`,
    globalThis.location.origin,
  );
  return loadDocumentationCategory(url.href);
});
