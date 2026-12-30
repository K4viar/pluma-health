import { useEffect, useId, useRef } from "react";
import { Button } from "./ui/primitives";

/**
 * Discard confirmation rendered as a state of the current modal: it replaces
 * the modal content instead of stacking a second dialog. "Continuar
 * editando" receives focus so Enter/Esc-by-habit never discards work.
 */
export function DiscardConfirmation({
  description = "As alterações não salvas serão perdidas.",
  onContinue,
  onDiscard,
}: {
  description?: string;
  onContinue: () => void;
  onDiscard: () => void;
}) {
  const titleId = useId();
  const continueRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    continueRef.current?.focus();
  }, []);
  return (
    <div className="grid gap-3" role="alertdialog" aria-labelledby={titleId}>
      <h3 id={titleId} className="text-base font-semibold">
        Descartar alterações?
      </h3>
      <p className="text-sm text-clinical-muted">{description}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={continueRef} type="button" variant="secondary" onClick={onContinue}>
          Continuar editando
        </Button>
        <Button type="button" variant="danger" onClick={onDiscard}>
          Descartar
        </Button>
      </div>
    </div>
  );
}
