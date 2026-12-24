import { Dialog } from "@pluma/ui";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./ui/primitives";

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

type ConfirmOptions = Pick<
  ConfirmDialogProps,
  "title" | "description" | "confirmLabel" | "cancelLabel" | "tone"
>;

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  tone = "primary",
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      {...(description !== undefined && { description })}
      onClose={() => {
        // While the action runs, closing would claim an exit that may not
        // have happened; Esc/backdrop/cancel wait for it to settle.
        if (!pending) onCancel();
      }}
      className="max-w-md"
    >
      <div className="flex flex-wrap justify-end gap-2 px-5 py-4" aria-busy={pending}>
        <Button
          type="button"
          variant="secondary"
          data-dialog-initial-focus={tone === "danger" ? "" : undefined}
          disabled={pending}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant={tone}
          data-dialog-initial-focus={tone === "primary" ? "" : undefined}
          disabled={pending}
          aria-busy={pending}
          onClick={onConfirm}
        >
          {pending ? "Aguarde…" : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

export function useConfirmDialog(): {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const resolve = resolver.current;
      resolver.current = null;
      resolve?.(false);
    };
  }, []);

  function confirm(nextOptions: ConfirmOptions): Promise<boolean> {
    if (!mounted.current || resolver.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      resolver.current = resolve;
      setOptions(nextOptions);
    });
  }

  function finish(confirmed: boolean): void {
    const resolve = resolver.current;
    resolver.current = null;
    setOptions(null);
    resolve?.(confirmed);
  }

  return {
    confirm,
    dialog: options && (
      <ConfirmDialog
        {...options}
        open
        onCancel={() => finish(false)}
        onConfirm={() => finish(true)}
      />
    ),
  };
}
