import { labUnitCompatible } from "@pluma/contracts/clinical/lab-measurement";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import {
  labAnalyteLabel,
  labApproval,
  labReviewNotices,
  reviewRows,
  type LabReviewRow,
} from "@pluma/client-runtime/lab-review";
import {
  labReviewNeedsPartialAcknowledgement,
  type LabExtractionProposal,
} from "@pluma/contracts/ai/ocr";
import type { Hub } from "../../hub";
import { chooseLabReport } from "../../patient-files";
import { Action, Dialog, Field, Message, Section, SwitchRow } from "../../ui";
import { useFileRead } from "../../use-file-read";

type Scope = {
  hub: Hub;
  patientId: string;
  consultationId: string | undefined;
  assertEncounterCurrent: () => void;
  onSaved: () => Promise<void>;
};

export function LabImport(props: Scope) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Action label="Importar laudo (PDF ou foto)" secondary onPress={() => setOpen(true)} />
      {open && <LabImportDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function LabImportDialog({
  hub,
  patientId,
  consultationId,
  assertEncounterCurrent,
  onSaved,
  close,
}: Scope & { close: () => void }) {
  const [refineLabels, setRefineLabels] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<typeof LabExtractionProposal.Type>();
  const [rows, setRows] = useState<LabReviewRow[]>([]);
  const [openPage, setOpenPage] = useState<number>();
  const request = useFileRead();
  const stacked = useWindowDimensions().width < 640;
  const [acknowledged, setAcknowledged] = useState(false);
  const approval = proposal ? labApproval(rows, proposal, acknowledged) : null;
  const save = useMutation({
    mutationFn: ({ id, input }: { id: string; input: NonNullable<typeof approval> }) => {
      assertEncounterCurrent();
      return hub.clinical.approveExtractedLabs(patientId, id, input);
    },
    onSuccess: async () => {
      await onSaved();
      close();
    },
  });
  const discard = (id: string) =>
    hub.clinical.discardExtractedLabs(patientId, id).catch(() => undefined);
  const cancel = () => {
    if (save.isPending) return;
    request.cancel();
    if (proposal?.rows.length) void discard(proposal.proposalId);
    close();
  };
  const choose = async () => {
    const signal = request.start();
    setReading(true);
    setError("");
    save.reset();
    const work = async () => {
      assertEncounterCurrent();
      const file = await chooseLabReport(hub);
      if (!file || signal.aborted) return;
      assertEncounterCurrent();
      if (proposal?.rows.length) await discard(proposal.proposalId);
      if (signal.aborted) return;
      setProposal(undefined);
      setRows([]);
      setAcknowledged(false);
      setOpenPage(undefined);
      assertEncounterCurrent();
      const result = await hub.clinical.extractLabs(
        patientId,
        {
          ...file,
          ...(consultationId && { consultationId }),
          ...(refineLabels && { refineLabels }),
        },
        signal,
      );
      if (signal.aborted) {
        if (result.rows.length) void discard(result.proposalId);
        return;
      }
      try {
        assertEncounterCurrent();
      } catch (cause) {
        if (result.rows.length) void discard(result.proposalId);
        throw cause;
      }
      setProposal(result);
      setRows(reviewRows(result));
    };
    return work()
      .catch((cause: unknown) => {
        if (!signal.aborted)
          setError(cause instanceof Error ? cause.message : "Não foi possível ler o laudo.");
      })
      .finally(() => {
        if (!signal.aborted) setReading(false);
      });
  };
  const edit = (id: string, change: Partial<Omit<LabReviewRow, "source">>) =>
    setRows((current) =>
      current.map((row) => (row.source.id === id ? { ...row, ...change } : row)),
    );

  return (
    <Dialog
      title="Importar laudo (PDF ou foto)"
      onClose={cancel}
      footer={
        <>
          {proposal && rows.length > 0 && (
            <Action
              label="Confirmar e salvar exames no prontuário"
              disabled={!approval || reading || save.isPending}
              loading={save.isPending}
              onPress={() => {
                if (approval) save.mutate({ id: proposal.proposalId, input: approval });
              }}
            />
          )}
          <Action label="Cancelar" secondary disabled={save.isPending} onPress={cancel} />
        </>
      }
    >
      <Action
        label="Escolher laudo"
        secondary
        disabled={reading || save.isPending}
        onPress={() => void choose()}
      />
      <SwitchRow
        label="Revisar rótulos incomuns com IA local ou enviar só rótulos pseudonimizados à nuvem sem retenção configurada"
        value={refineLabels}
        onValueChange={setRefineLabels}
        disabled={reading || save.isPending}
      />
      {reading && <Message activity="read">Reconhecendo o texto no computador da clínica…</Message>}
      {proposal && (
        <View style={[styles.sections, !stacked && styles.columns]}>
          <View style={!stacked && styles.column}>
            <Section title="Texto reconhecido no laudo">
              {proposal.report.pages.map(({ page, text }) => (
                <View key={page}>
                  <Action
                    label={openPage === page ? `Ocultar página ${page}` : `Ler página ${page}`}
                    secondary
                    onPress={() => setOpenPage(openPage === page ? undefined : page)}
                  />
                  {openPage === page && <Message>{text || "Sem texto reconhecido."}</Message>}
                </View>
              ))}
            </Section>
          </View>
          <View style={!stacked && styles.column}>
            <Section title="Resultados para conferência">
              <Message>
                Ao confirmar, o laudo original será arquivado com os exames selecionados.
              </Message>
              <Message>Inclua somente os resultados atuais que você conferiu no original.</Message>
              {labReviewNotices(proposal).map((notice) => (
                <Message key={notice} muted>
                  {notice}
                </Message>
              ))}
              {proposal.reviewSummary.unlistedNotices > 0 && (
                <Message>{`Mais ${proposal.reviewSummary.unlistedNotices} avisos não exibidos. Confira as páginas acima.`}</Message>
              )}
              {labReviewNeedsPartialAcknowledgement(proposal.reviewSummary) && (
                <SwitchRow
                  label="Conferi a leitura parcial e as omissões no original."
                  value={acknowledged}
                  disabled={save.isPending}
                  onValueChange={setAcknowledged}
                />
              )}
              {!rows.length && (
                <Message>
                  Nenhum exame compatível foi reconhecido. Confira o texto do laudo.
                </Message>
              )}
              {rows.map(({ source, included, value, unit, collectionDate }) => (
                <Section key={source.id} title={labAnalyteLabel(source.analyte)}>
                  <SwitchRow
                    label="Incluir resultado"
                    value={included}
                    disabled={save.isPending}
                    onValueChange={(include) => edit(source.id, { included: include })}
                  />
                  <Message
                    muted
                  >{`Página ${source.evidence.page} · ${source.evidence.excerpt}`}</Message>
                  {source.priorResultText && (
                    <Message muted>{`Anterior (não importado): ${source.priorResultText}`}</Message>
                  )}
                  {source.referenceRange && (
                    <Message
                      muted
                    >{`Referência (não importada): ${source.referenceRange}`}</Message>
                  )}
                  {source.collectionEvidence && (
                    <Message
                      muted
                    >{`Página ${source.collectionEvidence.page} · ${source.collectionEvidence.excerpt}`}</Message>
                  )}
                  {included && (
                    <>
                      <Field
                        label="Valor"
                        value={value}
                        editable={!save.isPending}
                        onChangeText={(text) => edit(source.id, { value: text })}
                      />
                      <Field
                        label="Unidade"
                        value={unit}
                        editable={!save.isPending}
                        error={
                          !labUnitCompatible(source.analyte, source.value, unit)
                            ? "Confira a unidade no laudo."
                            : undefined
                        }
                        onChangeText={(text) => edit(source.id, { unit: text })}
                      />
                      <Field
                        label="Data da coleta (DD/MM/AAAA)"
                        value={collectionDate}
                        maxLength={10}
                        editable={!save.isPending}
                        error={
                          source.collectionDate === null && !collectionDate
                            ? "Data da coleta ausente no laudo."
                            : undefined
                        }
                        onChangeText={(text) => edit(source.id, { collectionDate: text })}
                      />
                    </>
                  )}
                </Section>
              ))}
            </Section>
          </View>
        </View>
      )}
      {(error || save.error) && <Message error>{error || save.error?.message}</Message>}
    </Dialog>
  );
}

const styles = StyleSheet.create({
  sections: { gap: 12 },
  columns: { flexDirection: "row", alignItems: "flex-start" },
  column: { flex: 1, minWidth: 0 },
});
