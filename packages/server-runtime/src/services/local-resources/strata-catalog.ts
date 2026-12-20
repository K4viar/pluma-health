import type { StrataModelCatalog } from "@pluma/contracts/ai/local-resources";
import { AppError } from "@pluma/shared/errors";
import { Schema } from "effect";
import { resourceDownloadTls } from "./artifacts";

const vendorCatalog =
  "https://huggingface.co/api/models/strata-engine/Inkling-2-Mini-Strata/tree/main";
const decodeFiles = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number })),
);
const variants = [
  {
    id: "SQ-10",
    file: "Inkling-2-Mini-SQ-10.strata",
    recommendedVramGiB: 12,
  },
  {
    id: "SQ-15",
    file: "Inkling-2-Mini-SQ-15.strata",
    recommendedVramGiB: 16,
  },
  {
    id: "SQ-20",
    file: "Inkling-2-Mini-SQv2-20.strata",
    recommendedVramGiB: 24,
  },
] as const;

export async function fetchStrataModelCatalog(
  vramMib: number | null,
  signal: AbortSignal,
): Promise<StrataModelCatalog> {
  const files = await fetch(vendorCatalog, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    redirect: "error",
    tls: resourceDownloadTls(),
  })
    .then(async (response) => {
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Hugging Face HTTP " + response.status);
      }
      return decodeFiles(await response.json());
    })
    .catch(() => {
      throw new AppError(
        "O catálogo do Strata está indisponível. Tente novamente em instantes.",
        502,
      );
    });
  const hardware: StrataModelCatalog["hardware"] =
    vramMib !== null ? { kind: "nvidia", vramGiB: vramMib / 1024 } : { kind: "unknown" };
  const models = variants.flatMap(({ file, ...variant }) => {
    const entry = files.find((item) => item.path === file && item.size > 0);
    return entry ? [{ ...variant, downloadBytes: entry.size }] : [];
  });
  const recommendedModel =
    hardware.kind === "nvidia"
      ? (models.findLast((model) => hardware.vramGiB >= model.recommendedVramGiB)?.id ?? null)
      : null;
  return { hardware, models, recommendedModel };
}
