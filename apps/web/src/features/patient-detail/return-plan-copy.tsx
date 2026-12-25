import { useState, useLayoutEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { queryKeys } from "../../lib/api";
import { getLibraryTemplate, listLibraryTemplates } from "../../lib/api/library";
import type { ClinicalVisitType } from "@pluma/contracts/clinical/library";
import { clinicalDraftChoice, reviewedReturnText } from "@pluma/client-runtime/template-sections";
import { formatDateTime } from "@pluma/shared/patient-display";
import { getAccessEpoch } from "../../lib/access-scope";
import { Button } from "../../components/ui/primitives";

export function ReturnPlanCopy({
  patientId,
  consultationId,
  plan,
  onApply,
  disabled,
}: {
  patientId: string;
  consultationId: string;
  plan: string;
  onApply: (text: string) => void;
  disabled: boolean;
}) {
  const epoch = getAccessEpoch(),
    scope = JSON.stringify([epoch, patientId, consultationId, plan, disabled]);
  const live = useRef<string | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      live.current = null;
    };
  }, [scope]);
  const [open, setOpen] = useState(false);
  const read = () => workspaceApi.returnReview(patientId, consultationId);
  const q = useQuery({
    queryKey: workspaceKey("return-review", patientId, consultationId),
    queryFn: read,
    enabled: open && !disabled,
  });
  const apply = useMutation({
    mutationFn: async () => {
      if (!q.data || !open || disabled) throw new Error("Confira o plano anterior.");
      const text = reviewedReturnText(q.data, await read(), patientId, consultationId);
      if (live.current !== scope || epoch === null || getAccessEpoch() !== epoch)
        throw new Error("O rascunho mudou. Confira novamente.");
      const next = [plan.trimEnd(), text].filter(Boolean).join("\n");
      if (next.length > 4000)
        throw new Error(
          "A conduta ficaria acima de 4.000 caracteres. Edite o rascunho antes de copiar.",
        );
      onApply(next);
      setOpen(false);
    },
  });
  return (
    <div className="grid gap-1">
      {!open ? (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
          Consultar conduta anterior
        </Button>
      ) : (
        <>
          {q.data?.previous?.plan.trim() && !q.error ? (
            <>
              <p className="whitespace-pre-wrap text-xs">
                Conduta de {formatDateTime(q.data.previous.completedAt)}: {q.data.previous.plan}
              </p>
              <Button
                type="button"
                disabled={disabled || apply.isPending || q.isFetching}
                variant="secondary"
                onClick={() => apply.mutate()}
              >
                Acrescentar ao rascunho
              </Button>
            </>
          ) : (
            <p>
              {q.error?.message ??
                (q.isPending ? "Consultando…" : "Nenhuma conduta anterior registrada.")}
            </p>
          )}
          {apply.error && <p role="alert">{apply.error.message}</p>}
          <Button
            type="button"
            disabled={apply.isPending}
            variant="ghost"
            onClick={() => setOpen(false)}
          >
            Fechar
          </Button>
        </>
      )}
    </div>
  );
}

export function ClinicalDraftShortcut({
  patientId,
  encounterId,
  visitType,
  assessment,
  plan,
  change,
  disabled,
}: {
  patientId: string;
  encounterId: string;
  visitType: ClinicalVisitType | null | undefined;
  assessment: string;
  plan: string;
  change: (field: "plan" | "assessment", text: string) => void;
  disabled: boolean;
}) {
  const epoch = getAccessEpoch(),
    scope = JSON.stringify([epoch, patientId, encounterId, visitType, assessment, plan, disabled]);
  const live = useRef<string | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      live.current = null;
    };
  }, [scope]);
  const q = useQuery({
    queryKey: [...queryKeys.clinicalLibraryRoot, "templates"],
    queryFn: () => listLibraryTemplates(),
    enabled: !disabled,
  });
  const choices = (q.data ?? []).flatMap((t) => clinicalDraftChoice(t, visitType) ?? []);
  const [selected, setSelected] = useState("");
  const item = choices.find((c) => c.revision === selected);
  const add = useMutation({
    mutationFn: async () => {
      if (!item || disabled) throw new Error("Escolha e confira o modelo.");
      const current = await getLibraryTemplate(item.id);
      if (
        live.current !== scope ||
        getAccessEpoch() !== epoch ||
        epoch === null ||
        current.contentRevision !== item.revision
      )
        throw new Error("O modelo ou o rascunho mudou. Confira novamente.");
      const value = [item.field === "plan" ? plan : assessment, item.text]
        .filter(Boolean)
        .join("\n");
      if (value.length > 4000) throw new Error("O campo excederia 4.000 caracteres.");
      change(item.field, value);
      setSelected("");
    },
  });
  return choices.length ? (
    <div className="grid gap-1">
      <label>
        Atalho para avaliação ou conduta
        <select
          disabled={add.isPending}
          value={item?.revision ?? ""}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">Escolher modelo</option>
          {choices.map((c) => (
            <option key={c.id} value={c.revision}>
              {[c.shortcut, c.title].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
      </label>
      {item && (
        <>
          <p className="whitespace-pre-wrap text-sm">{item.text}</p>
          <Button
            type="button"
            variant="secondary"
            disabled={disabled || add.isPending}
            onClick={() => add.mutate()}
          >
            Acrescentar à {item.field === "plan" ? "conduta" : "avaliação"}
          </Button>
        </>
      )}
      {add.error && <p role="alert">{add.error.message}</p>}
    </div>
  ) : null;
}
