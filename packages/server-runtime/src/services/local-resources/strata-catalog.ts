import type { StrataModelCatalog } from "@medsuite/contracts/ai/local-resources";
import { AppError } from "@medsuite/shared/errors";
import { totalmem } from "node:os";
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
    recommendedUnifiedGiB: 16,
  },
  {
    id: "SQ-15",
    file: "Inkling-2-Mini-SQ-15.strata",
    recommendedVramGiB: 16,
    recommendedUnifiedGiB: 24,
  },
  {
    id: "SQ-20",
    file: "Inkling-2-Mini-SQv2-20.strata",
    recommendedVramGiB: 24,
    recommendedUnifiedGiB: 32,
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
    vramMib !== null
      ? { kind: "nvidia", vramGiB: Math.round(vramMib / 1024) }
      : process.platform === "darwin" && process.arch === "arm64"
        ? { kind: "appleSilicon", memoryGiB: Math.round(totalmem() / 1024 ** 3) }
        : { kind: "unknown" };
  const models = variants.flatMap(({ file, ...variant }) => {
    const entry = files.find((item) => item.path === file && item.size > 0);
    return entry ? [{ ...variant, downloadBytes: entry.size }] : [];
  });
  const recommendedModel =
    models.findLast((model) => {
      if (hardware.kind === "nvidia") return hardware.vramGiB >= model.recommendedVramGiB;
      if (hardware.kind === "appleSilicon")
        return hardware.memoryGiB >= model.recommendedUnifiedGiB;
      return false;
    })?.id ?? null;
  return { hardware, models, recommendedModel };
}
