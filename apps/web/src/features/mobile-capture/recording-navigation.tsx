import type { VoiceCapture } from "@pluma/client-runtime";
import { useBlocker } from "@tanstack/react-router";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { clientRuntime } from "../../connection/runtime";

export function RecordingNavigation({ capture }: { capture: VoiceCapture }) {
  const { confirm, dialog } = useConfirmDialog();
  const state = () => clientRuntime.atoms.get(capture.state);
  useBlocker({
    enableBeforeUnload: () => state().phase !== "idle",
    shouldBlockFn: async ({ current, next }) => {
      if (
        next.pathname === "/login" ||
        clientRuntime.authorization.getAccessScope().blocked ||
        (current.pathname === next.pathname &&
          JSON.stringify(current.search) === JSON.stringify(next.search))
      )
        return false;
      const { phase } = state();
      if (phase === "idle") return false;
      if (
        phase !== "stopping" &&
        !(await confirm({
          title: "Encerrar a gravação e sair?",
          description:
            "O microfone será desligado. Aguarde o envio do áudio antes de sair desta tela.",
          confirmLabel: "Encerrar e sair",
          cancelLabel: "Continuar gravando",
          tone: "danger",
        }))
      )
        return true;
      await capture.stop();
      return Boolean(state().error || state().warning);
    },
  });
  return dialog;
}
