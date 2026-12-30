import type { DeltaConflictReview, DeltaPreflightResult } from "@pluma/contracts/vault-delta";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ScreenProps } from "../../navigation";
import { Action, ActionRow, Badge, Banner, Field, Message, Section } from "../../ui";
import { View } from "react-native";
import { Load, Row, Save, dateTime } from "../controls";

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export function VaultDeltaSync({ hub }: ScreenProps) {
  const queries = useQueryClient();
  const [fromSeq, setFromSeq] = useState("");
  const [throughSeq, setThroughSeq] = useState("");
  const [exportedSha, setExportedSha] = useState("");
  const [preflightJobId, setPreflightJobId] = useState("");
  const [applyJobId, setApplyJobId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [activeConflictId, setActiveConflictId] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ["delta-status"],
    queryFn: hub.delta.status,
  });

  const preflightJobQuery = useQuery({
    queryKey: ["delta-job", preflightJobId],
    queryFn: () => hub.delta.job(preflightJobId),
    enabled: Boolean(preflightJobId),
    refetchInterval: (q) => {
      const s = q.state.data?.job.status;
      return s === "queued" || s === "running" ? 1000 : false;
    },
  });

  const applyJobQuery = useQuery({
    queryKey: ["delta-job", applyJobId],
    queryFn: () => hub.delta.job(applyJobId),
    enabled: Boolean(applyJobId),
    refetchInterval: (q) => {
      const s = q.state.data?.job.status;
      return s === "queued" || s === "running" ? 1000 : false;
    },
  });

  const preflight: DeltaPreflightResult | null =
    preflightJobQuery.data?.job.status === "succeeded" &&
    preflightJobQuery.data.job.result?.type === "delta-preflight"
      ? preflightJobQuery.data.job.result
      : null;

  const applied =
    applyJobQuery.data?.job.status === "succeeded" &&
    applyJobQuery.data.job.result?.type === "delta-apply"
      ? applyJobQuery.data.job.result
      : null;

  const conflictIds = Array.from(
    new Set([
      ...(statusQuery.data?.pendingConflictStreamIds ?? []),
      ...(applied?.pendingReviewStreamIds ?? []),
    ]),
  );

  return (
    <Section
      title="Sincronização entre cofres"
      description="Exporte ou importe arquivos assinados entre computadores do mesmo cofre."
      icon="database-backup"
    >
      <Load query={statusQuery}>
        {(status) => (
          <>
            <Message muted>
              {`Cofre ${shortId(status.vaultId)} · Dispositivo local ${shortId(status.deviceId)} · Sequência 1 até ${status.latestDeviceSeq}`}
            </Message>
            {status.devices.map((device, index) => (
              <Row
                key={device.deviceId}
                title={`Dispositivo ${shortId(device.deviceId)}`}
                detail={`Última sequência: ${device.latestSeq}`}
                badge={device.isLocal ? <Badge tone="blue">Servidor</Badge> : undefined}
                last={index === status.devices.length - 1}
              />
            ))}
            <Field
              label="Sequência inicial (opcional)"
              keyboardType="number-pad"
              value={fromSeq}
              onChangeText={setFromSeq}
            />
            <Field
              label="Sequência final (opcional)"
              keyboardType="number-pad"
              value={throughSeq}
              onChangeText={setThroughSeq}
            />
            <Save
              label="Exportar arquivo de sincronização"
              disabled={status.latestDeviceSeq === 0}
              run={() => {
                const from = fromSeq.trim() ? Number(fromSeq.trim()) : undefined;
                const through = throughSeq.trim() ? Number(throughSeq.trim()) : undefined;
                return hub.deltaFiles.save({
                  ...(from !== undefined && Number.isInteger(from) && from >= 1
                    ? { fromDeviceSeq: from }
                    : {}),
                  ...(through !== undefined && Number.isInteger(through) && through >= 1
                    ? { throughDeviceSeq: through }
                    : {}),
                });
              }}
              done={(sha) => setExportedSha(sha)}
            />
            <View style={{ minHeight: 54 }}>
              {exportedSha ? (
                <Banner tone="success">{`Arquivo exportado · SHA-256: ${exportedSha}`}</Banner>
              ) : null}
            </View>
          </>
        )}
      </Load>

      <Section subtle title="Importar arquivo de sincronização">
        {!preflightJobId ? (
          <Save
            label="Escolher e validar arquivo de sincronização"
            run={async () => {
              const uploaded = await hub.deltaFiles.upload();
              const job = await hub.delta.preflight({
                uploadId: uploaded.uploadId,
                requestId: hub.newRequestId(),
              });
              return job.jobId;
            }}
            done={(jobId) => {
              setPreflightJobId(jobId);
              setApplyJobId("");
              setConfirmation("");
            }}
          />
        ) : null}

        {preflightJobId && !preflight ? (
          preflightJobQuery.data?.job.error ? (
            <Message error>{preflightJobQuery.data.job.error}</Message>
          ) : (
            <Message muted activity="assemble">
              Validando integridade e assinatura do arquivo…
            </Message>
          )
        ) : null}

        {preflight ? (
          <>
            <Message>
              {`Origem ${shortId(preflight.sourceDeviceId)} · sequências ${preflight.fromDeviceSeq} a ${preflight.throughDeviceSeq}`}
            </Message>
            <Message>
              {`${preflight.cleanNew} novos limpos · ${preflight.conflictingNew} conflitos · ${preflight.duplicates} duplicados`}
            </Message>
            <Message muted>{`Prévia válida até ${dateTime(preflight.expiresAt)}`}</Message>
            <Field
              label="Digite APLICAR para confirmar"
              autoCapitalize="characters"
              value={confirmation}
              onChangeText={setConfirmation}
            />
            <Save
              label="Aplicar sincronização"
              confirm="Aplicar este arquivo de sincronização no cofre do servidor?"
              disabled={confirmation !== "APLICAR"}
              run={() =>
                hub.delta.apply({
                  preflightId: preflight.preflightId,
                  sourceSha256: preflight.sourceSha256,
                  requestId: hub.newRequestId(),
                  confirmation: "APLICAR",
                })
              }
              done={(r) => {
                setApplyJobId(r.jobId);
                setConfirmation("");
                void queries.invalidateQueries({ queryKey: ["delta-status"] });
              }}
            />
          </>
        ) : null}

        {applied ? (
          <Banner tone="success">
            {`Aplicado: ${applied.imported} importado(s), ${applied.cleanNew} limpo(s), ${applied.conflictingNew} em conflito.`}
          </Banner>
        ) : null}

        {preflightJobId ? (
          <Save
            label="Descartar prévia"
            run={hub.delta.discard}
            done={() => {
              setPreflightJobId("");
              setConfirmation("");
            }}
          />
        ) : null}
      </Section>

      <Section subtle title="Conflitos pendentes">
        {conflictIds.length === 0 ? (
          <Message muted>Nenhum conflito pendente de revisão.</Message>
        ) : (
          conflictIds.map((streamId, index) => (
            <Row
              key={streamId}
              title={`Conflito de sincronização ${index + 1}`}
              detail="Toque para revisar e escolher a versão ativa"
              badge={<Badge tone="amber">Conflito</Badge>}
              last={index === conflictIds.length - 1}
              onPress={() => setActiveConflictId(streamId)}
            />
          ))
        )}
        {activeConflictId ? (
          <AndroidConflictResolver
            hub={hub}
            streamId={activeConflictId}
            onClose={() => setActiveConflictId(null)}
            onResolved={async () => {
              setActiveConflictId(null);
              await queries.invalidateQueries({ queryKey: ["delta-status"] });
            }}
          />
        ) : null}
      </Section>
    </Section>
  );
}

function conflictValueLines(value: unknown): string {
  if (value === null || value === undefined) return "Sem valor registrado";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return "—";
  if (Array.isArray(value)) return value.map(conflictValueLines).join(", ");
  const entries = Object.entries(value);
  if (!entries.length) return "Sem campos preenchidos";
  return entries
    .map(([field, fieldValue]) => {
      const label = field
        .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
        .replace(/[_-]+/gu, " ")
        .replace(/^./u, (initial) => initial.toLocaleUpperCase("pt-BR"));
      const text =
        fieldValue === null || fieldValue === undefined ? "—" : conflictValueLines(fieldValue);
      return `${label}: ${text}`;
    })
    .join("\n");
}

function AndroidConflictResolver({
  hub,
  streamId,
  onClose,
  onResolved,
}: {
  hub: ScreenProps["hub"];
  streamId: string;
  onClose: () => void;
  onResolved: () => Promise<void>;
}) {
  const [selectedHead, setSelectedHead] = useState("");
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const reviewQuery = useQuery({
    queryKey: ["delta-conflict", streamId],
    queryFn: () => hub.delta.reviewConflict(streamId),
  });
  const resolveMutation = useMutation({
    mutationFn: (review: DeltaConflictReview) =>
      hub.delta.resolveConflict(streamId, {
        requestId: hub.newRequestId(),
        selectedHead,
        reviewedHeads: review.alternatives.map((item) => item.revision.head),
        reason: reason.trim(),
        confirmation: "RESOLVER",
      }),
    onSuccess: onResolved,
  });

  return (
    <Section title="Revisão de conflito">
      <Load query={reviewQuery}>
        {(review) => (
          <>
            <Message muted>{`Versão base (v${review.commonAncestor.revision.version})`}</Message>
            <Message>{conflictValueLines(review.commonAncestor.value)}</Message>
            {review.alternatives.map((alt, index) => {
              const chosen = selectedHead === alt.revision.head;
              return (
                <Section
                  key={alt.revision.head}
                  subtle
                  title={`Alternativa ${index + 1} (v${alt.revision.version})`}
                >
                  <Message muted>{dateTime(alt.recordedAt)}</Message>
                  <Message>{conflictValueLines(alt.value)}</Message>
                  <Action
                    size="sm"
                    variant={chosen ? "primary" : "secondary"}
                    label={chosen ? "Versão selecionada" : "Manter esta versão"}
                    onPress={() => setSelectedHead(alt.revision.head)}
                  />
                </Section>
              );
            })}
            <Field label="Motivo da decisão" value={reason} onChangeText={setReason} />
            <Field
              label="Digite RESOLVER para confirmar"
              autoCapitalize="characters"
              value={confirmation}
              onChangeText={setConfirmation}
            />
            {resolveMutation.error ? (
              <Message error>{resolveMutation.error.message}</Message>
            ) : null}
            <ActionRow>
              <Action
                size="sm"
                label="Confirmar resolução"
                loading={resolveMutation.isPending}
                activity="transfer"
                disabled={
                  !selectedHead ||
                  reason.trim().length < 3 ||
                  confirmation !== "RESOLVER" ||
                  resolveMutation.isPending
                }
                onPress={() => resolveMutation.mutate(review)}
              />
              <Action size="sm" variant="secondary" label="Fechar conflito" onPress={onClose} />
            </ActionRow>
          </>
        )}
      </Load>
    </Section>
  );
}
