import type { ReactNode } from "react";
import {
  DialogConfirmationProvider,
  useDialogConfirmation,
  type ShowDialogConfirmation,
} from "./dialog-host";
import { ConfirmationContent, Dialog } from "./ui";

export function useClinicalAlert(): ShowDialogConfirmation {
  const context = useDialogConfirmation();
  if (!context) throw new Error("A confirmação exige uma sessão clínica.");
  return context.show;
}

function StandaloneConfirmation({ children }: { children: ReactNode }) {
  const context = useDialogConfirmation();
  const confirmation = context?.confirmation;
  return (
    <>
      {children}
      {confirmation && confirmation.targetId === null && context ? (
        <Dialog
          confirmationHost={false}
          title={confirmation.title}
          onClose={() => context.finish()}
        >
          <ConfirmationContent confirmation={confirmation} onFinish={context.finish} />
        </Dialog>
      ) : null}
    </>
  );
}

export function ClinicalAlerts({ children }: { children: ReactNode }) {
  return (
    <DialogConfirmationProvider>
      <StandaloneConfirmation>{children}</StandaloneConfirmation>
    </DialogConfirmationProvider>
  );
}
