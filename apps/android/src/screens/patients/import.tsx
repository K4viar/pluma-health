import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import {
  createImportOperations,
  patientImportFieldKeys,
  patientImportFieldLabels,
  requiredPatientImportFields,
} from "@pluma/client-runtime/operations/imports";
import type {
  PatientImportApplyOutput,
  PatientImportFormat,
  PatientImportMapping,
  PatientImportPreviewOutput,
  PatientImportResolutionAction,
} from "@pluma/contracts/patient-import";
import type { Hub } from "../../hub";
import { chooseKnowledgeFile } from "../../patient-files";
import { Action, Badge, Banner, Dialog, Field, Message, SelectField } from "../../ui";

type WizardStep = 1 | 2 | 3 | 4;

const formatOptions: ReadonlyArray<readonly [PatientImportFormat, string]> = [
  ["csv", "CSV (planilha)"],
  ["json", "JSON"],
];

const resolutionOptions: ReadonlyArray<
  readonly ["pending" | PatientImportResolutionAction, string]
> = [
  ["pending", "Escolher decisão…"],
  ["create", "Criar novo"],
  ["skip", "Ignorar"],
];

const outcomeLabels: Record<PatientImportApplyOutput["results"][number]["outcome"], string> = {
  created: "Criado",
  replayed: "Reaproveitado",
  skipped: "Ignorado",
  failed: "Falha",
};

export function PatientImportDialog({
  hub,
  onClose,
  onImported,
}: {
  hub: Hub;
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const imports = createImportOperations(hub.origin, hub.http);
  const [step, setStep] = useState<WizardStep>(1);
  const [format, setFormat] = useState<PatientImportFormat>("csv");
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [mapping, setMapping] = useState<PatientImportMapping>({
    fullName: "",
    cpf: "",
    birthDate: "",
    sex: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  });
  const [preview, setPreview] = useState<PatientImportPreviewOutput | null>(null);
  const [batchRequestId, setBatchRequestId] = useState(() => hub.newRequestId());
  const [resolutions, setResolutions] = useState<Record<number, PatientImportResolutionAction>>({});
  const [result, setResult] = useState<PatientImportApplyOutput | null>(null);

  const picking = useMutation({
    mutationFn: async () => {
      setFileError("");
      const selected = await chooseKnowledgeFile(hub);
      if (!selected) return null;
      if (!("contentText" in selected)) {
        throw new Error(
          "Selecione um arquivo CSV ou TXT de texto (ou cole o conteúdo JSON abaixo).",
        );
      }
      const nextFormat: PatientImportFormat = selected.fileName.toLowerCase().endsWith(".json")
        ? "json"
        : "csv";
      return {
        fileName: selected.fileName,
        format: nextFormat,
        content: selected.contentText,
      };
    },
    onSuccess: (picked) => {
      if (!picked) return;
      setFileName(picked.fileName);
      setFormat(picked.format);
      setContent(picked.content);
      setPreview(null);
      setMapping({
        fullName: "",
        cpf: "",
        birthDate: "",
        sex: "",
        phone: "",
        email: "",
        address: "",
        notes: "",
      });
      setResolutions({});
      setResult(null);
    },
    onError: (error) => {
      setFileError(error.message);
    },
  });

  const previewMutation = useMutation({
    mutationFn: (overrideMapping?: PatientImportMapping) =>
      imports.previewPatientImport({
        format,
        content,
        ...(overrideMapping !== undefined ? { mapping: overrideMapping } : {}),
      }),
    onSuccess: (data, overrideMapping) => {
      setPreview(data);
      setMapping(data.appliedMapping);
      setBatchRequestId(hub.newRequestId());
      setResolutions({});
      setResult(null);
      setStep(overrideMapping === undefined ? 2 : 3);
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error("Gere a pré-visualização antes de aplicar.");
      return imports.applyPatientImport({
        batchRequestId,
        format,
        content,
        mapping,
        expectedPreviewDigest: preview.previewDigest,
        resolutions: Object.entries(resolutions).map(([rowIndex, action]) => ({
          rowIndex: Number(rowIndex),
          action,
        })),
      });
    },
    onSuccess: async (data) => {
      setResult(data);
      setStep(4);
      if (data.createdCount > 0 || data.replayedCount > 0) {
        await onImported();
      }
    },
  });

  const pending = picking.isPending || previewMutation.isPending || applyMutation.isPending;
  const unresolvedHomonyms =
    preview?.rows.filter((row) => row.status === "homonym_warning" && !resolutions[row.rowIndex]) ??
    [];

  return (
    <Dialog
      title="Importar pacientes"
      subtitle={`Etapa ${step} de 4`}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {step === 1 ? (
        <>
          <Message muted>
            Escolha um arquivo CSV/TXT ou cole o conteúdo CSV ou JSON (até 500 linhas). Duplicatas
            de CPF e homônimos nunca são mesclados automaticamente.
          </Message>
          <SelectField
            label="Formato"
            options={formatOptions}
            value={format}
            disabled={pending}
            onChange={setFormat}
          />
          <Action
            secondary
            icon="file-text"
            label={picking.isPending ? "Abrindo arquivo…" : "Escolher arquivo CSV/TXT"}
            loading={picking.isPending}
            disabled={pending}
            onPress={() => picking.mutate()}
          />
          {fileName ? <Message muted>{`Arquivo selecionado: ${fileName}`}</Message> : null}
          <Field
            label="Ou cole o conteúdo CSV/JSON"
            multiline
            value={content}
            editable={!pending}
            onChangeText={(value) => {
              setContent(value);
              setPreview(null);
            }}
          />
          {fileError ? <Message error>{fileError}</Message> : null}
          {previewMutation.error ? <Message error>{previewMutation.error.message}</Message> : null}
          <Action
            label={previewMutation.isPending ? "Analisando…" : "Analisar colunas"}
            loading={previewMutation.isPending}
            disabled={!content.trim() || pending}
            onPress={() => previewMutation.mutate(undefined)}
          />
          <Action secondary label="Cancelar" disabled={pending} onPress={onClose} />
        </>
      ) : null}

      {step === 2 && preview ? (
        <>
          <Message muted>
            {`Confira o mapeamento das ${preview.detectedColumns.length} colunas detectadas.`}
          </Message>
          {patientImportFieldKeys.map((field) => {
            const options: ReadonlyArray<readonly [string, string]> = [
              ["", "Não mapear"],
              ...preview.detectedColumns.map((col) => [col, col] as const),
            ];
            return (
              <SelectField
                key={field}
                label={`${patientImportFieldLabels[field]}${requiredPatientImportFields.has(field) ? " *" : ""}`}
                options={options}
                value={mapping[field] ?? ""}
                disabled={pending}
                onChange={(next) => setMapping((previous) => ({ ...previous, [field]: next }))}
              />
            );
          })}
          {previewMutation.error ? <Message error>{previewMutation.error.message}</Message> : null}
          <Action
            label={previewMutation.isPending ? "Validando…" : "Gerar pré-visualização"}
            loading={previewMutation.isPending}
            disabled={pending}
            onPress={() => previewMutation.mutate(mapping)}
          />
          <Action secondary label="Voltar" disabled={pending} onPress={() => setStep(1)} />
        </>
      ) : null}

      {step === 3 && preview ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Badge tone="green">{`Prontos: ${preview.counts.ready}`}</Badge>
            <Badge tone={preview.counts.homonymWarning > 0 ? "amber" : "slate"}>
              {`Homônimos: ${preview.counts.homonymWarning}`}
            </Badge>
            <Badge tone={preview.counts.duplicateCpf > 0 ? "red" : "slate"}>
              {`CPF dup.: ${preview.counts.duplicateCpf}`}
            </Badge>
            <Badge tone={preview.counts.invalid > 0 ? "red" : "slate"}>
              {`Inválidos: ${preview.counts.invalid}`}
            </Badge>
          </View>
          {unresolvedHomonyms.length > 0 ? (
            <Banner tone="warning">
              {`Defina explicitamente (criar novo ou ignorar) os ${unresolvedHomonyms.length} homônimos pendentes.`}
            </Banner>
          ) : null}
          {preview.rows.map((row) => (
            <View key={row.rowIndex} style={{ gap: 4 }}>
              <Message>{`Linha ${row.rowIndex + 1}: ${row.sourceSummary}`}</Message>
              {row.errors.length > 0 ? <Message error>{row.errors.join(" ")}</Message> : null}
              {row.matches.map((match) => (
                <Message key={match.patientId} muted>
                  {`Correspondência: ${match.fullName}${match.birthDate ? ` (${match.birthDate})` : ""}${match.cpfMasked ? ` · ${match.cpfMasked}` : ""}`}
                </Message>
              ))}
              {row.status === "homonym_warning" ? (
                <SelectField
                  label={`Decisão linha ${row.rowIndex + 1}`}
                  options={resolutionOptions}
                  value={resolutions[row.rowIndex] ?? "pending"}
                  disabled={pending}
                  onChange={(value) =>
                    setResolutions((previous) => {
                      const updated = { ...previous };
                      if (value === "create" || value === "skip") updated[row.rowIndex] = value;
                      else delete updated[row.rowIndex];
                      return updated;
                    })
                  }
                />
              ) : row.status === "duplicate_cpf" ? (
                <Message muted>Ignorado automaticamente (CPF já cadastrado).</Message>
              ) : null}
            </View>
          ))}
          {applyMutation.error ? (
            <>
              <Message error>{applyMutation.error.message}</Message>
              <Action
                secondary
                label="Revalidar pré-visualização"
                disabled={pending}
                onPress={() => previewMutation.mutate(mapping)}
              />
            </>
          ) : null}
          <Action
            label={applyMutation.isPending ? "Importando…" : "Aplicar importação"}
            loading={applyMutation.isPending}
            disabled={pending || unresolvedHomonyms.length > 0}
            onPress={() => applyMutation.mutate()}
          />
          <Action secondary label="Ajustar colunas" disabled={pending} onPress={() => setStep(2)} />
        </>
      ) : null}

      {step === 4 && result ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Badge tone="green">{`Criados: ${result.createdCount}`}</Badge>
            <Badge tone="blue">{`Reaproveitados: ${result.replayedCount}`}</Badge>
            <Badge tone="slate">{`Ignorados: ${result.skippedCount}`}</Badge>
            <Badge tone={result.failedCount > 0 ? "red" : "slate"}>
              {`Falhas: ${result.failedCount}`}
            </Badge>
          </View>
          {result.results.map((item) => (
            <Message key={item.rowIndex} error={item.outcome === "failed"}>
              {`Linha ${item.rowIndex + 1} · ${outcomeLabels[item.outcome]}${item.reason ? `: ${item.reason}` : item.patientId ? ` (${item.patientId})` : ""}`}
            </Message>
          ))}
          <Action label="Concluir" onPress={onClose} />
        </>
      ) : null}
    </Dialog>
  );
}
