import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AlertButton, AlertOptions } from "react-native";
import { Action, Dialog, Message } from "./ui";

type Confirmation = {
  title: string;
  message: string;
  buttons: readonly AlertButton[];
  options?: AlertOptions | undefined;
};

type ShowAlert = (
  title: string,
  message: string,
  buttons: readonly AlertButton[],
  options?: AlertOptions,
) => void;

const Alerts = createContext<ShowAlert | null>(null);

export function useClinicalAlert() {
  const show = useContext(Alerts);
  if (!show) throw new Error("A confirmação exige uma sessão clínica.");
  return show;
}

export function ClinicalAlerts({ children }: { children: ReactNode }) {
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const pending = useRef<Confirmation | undefined>(undefined);
  useEffect(() => () => pending.current?.options?.onDismiss?.(), []);
  const show = useCallback<ShowAlert>((title, message, buttons, options) => {
    pending.current?.options?.onDismiss?.();
    const next = { title, message, buttons, options };
    pending.current = next;
    setConfirmation(next);
  }, []);
  const finish = (button?: AlertButton) => {
    if (!confirmation || pending.current !== confirmation) return;
    pending.current = undefined;
    setConfirmation(undefined);
    if (button) button.onPress?.();
    else confirmation.options?.onDismiss?.();
  };
  return (
    <Alerts.Provider value={show}>
      {children}
      {confirmation && (
        <Dialog title={confirmation.title} onClose={() => finish()}>
          <Message>{confirmation.message}</Message>
          {confirmation.buttons.map((button) => (
            <Action
              key={button.text}
              label={button.text ?? "Fechar"}
              variant={
                button.style === "cancel"
                  ? "secondary"
                  : button.style === "destructive"
                    ? "danger"
                    : "primary"
              }
              onPress={() => finish(button)}
            />
          ))}
        </Dialog>
      )}
    </Alerts.Provider>
  );
}
