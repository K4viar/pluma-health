import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AlertButton, AlertOptions } from "react-native";

export type ConfirmationOptions = AlertOptions & {
  /**
   * Hold-to-delete layer (details #2) for routine non-clinical destruction:
   * the confirming button must be held, inside this same confirmation. It
   * never replaces confirmation of an irreversible clinical action.
   */
  holdToConfirm?: boolean;
};

export type DialogConfirmation = {
  title: string;
  message: string;
  buttons: readonly AlertButton[];
  options?: ConfirmationOptions | undefined;
  targetId: string | null;
};

export type ShowDialogConfirmation = (
  title: string,
  message: string,
  buttons: readonly AlertButton[],
  options?: ConfirmationOptions,
) => void;

type DialogHostContext = {
  confirmation: DialogConfirmation | undefined;
  show: ShowDialogConfirmation;
  finish: (button?: AlertButton) => void;
  register: (id: string) => void;
  unregister: (id: string) => void;
};

const Hosts = createContext<DialogHostContext | null>(null);

export function DialogConfirmationProvider({ children }: { children: ReactNode }) {
  const [confirmation, setConfirmation] = useState<DialogConfirmation>();
  const pending = useRef<DialogConfirmation | undefined>(undefined);
  const hosts = useRef<string[]>([]);
  useEffect(() => () => pending.current?.options?.onDismiss?.(), []);
  const retarget = useCallback((targetId: string | null) => {
    const current = pending.current;
    if (!current || current.targetId === targetId) return;
    const next = { ...current, targetId };
    pending.current = next;
    setConfirmation(next);
  }, []);
  const show = useCallback<ShowDialogConfirmation>((title, message, buttons, options) => {
    pending.current?.options?.onDismiss?.();
    const next = { title, message, buttons, options, targetId: hosts.current.at(-1) ?? null };
    pending.current = next;
    setConfirmation(next);
  }, []);
  const finish = useCallback((button?: AlertButton) => {
    const current = pending.current;
    if (!current) return;
    pending.current = undefined;
    setConfirmation(undefined);
    if (button) button.onPress?.();
    else current.options?.onDismiss?.();
  }, []);
  const register = useCallback(
    (id: string) => {
      if (!hosts.current.includes(id)) hosts.current.push(id);
      if (pending.current && pending.current.targetId === null) retarget(id);
    },
    [retarget],
  );
  const unregister = useCallback(
    (id: string) => {
      hosts.current = hosts.current.filter((host) => host !== id);
      if (pending.current?.targetId === id) retarget(hosts.current.at(-1) ?? null);
    },
    [retarget],
  );
  const value = useMemo(
    () => ({ confirmation, show, finish, register, unregister }),
    [confirmation, show, finish, register, unregister],
  );
  return <Hosts.Provider value={value}>{children}</Hosts.Provider>;
}

export function useDialogConfirmation() {
  return useContext(Hosts);
}

export function useDialogHost(id: string, enabled: boolean) {
  const context = useContext(Hosts);
  const register = context?.register;
  const unregister = context?.unregister;
  useEffect(() => {
    if (!enabled || !register || !unregister) return undefined;
    register(id);
    return () => unregister(id);
  }, [id, enabled, register, unregister]);
  const confirmation =
    enabled && context?.confirmation?.targetId === id ? context.confirmation : undefined;
  return { confirmation, finish: context?.finish };
}
