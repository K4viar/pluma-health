import * as React from "react";
import { useEffect, useRef } from "react";
import { ArrowLeft, X } from "lucide-react";

import { CalculatorActionButton } from "../../../shared/components/calculator/index";

import readingCardImg from "@pluma/medcalc-presentation/assets/nihss/reading-sentences-ptbr.svg";

import {
  nihssPrintablePictures,
  nihssStimuli,
  type StimulusType,
} from "@pluma/medcalc-presentation/instruments/nihss-stimuli";
export type { StimulusType };

interface PatientModeProps {
  stimulus: StimulusType;
  onClose: () => void;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}

const PatientMode: React.FC<PatientModeProps> = ({ stimulus, onClose, returnFocusTo }) => {
  const config = nihssStimuli[stimulus];
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();

    const trigger = returnFocusTo.current;
    return () => trigger?.focus();
  }, [returnFocusTo]);

  const closeDialog = () => dialogRef.current?.close();

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none animate-none! overflow-y-auto border-0 bg-clinical-bg p-0 backdrop:animate-none! backdrop:bg-clinical-bg!"
      aria-modal="true"
      aria-labelledby="nihss-patient-mode-title"
    >
      <div className="mx-auto flex min-h-full max-w-7xl flex-col px-3 pb-4 pt-3 sm:px-5 sm:pb-5 sm:pt-4">
        <div className="flex items-start justify-between gap-3 rounded-[1.5rem] border border-(--clinical-border) bg-(--clinical-surface) px-4 py-3 shadow-sm backdrop-blur">
          <div>
            <p className="text-[11px] font-black uppercase tracking-[0.24em] text-clinical-muted">
              Modo paciente
            </p>
            <h2
              id="nihss-patient-mode-title"
              className="font-display text-xl font-black tracking-tight text-clinical-text sm:text-2xl"
            >
              {config.title}
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-clinical-muted">
              {config.subtitle}
            </p>
          </div>

          <CalculatorActionButton
            onClick={closeDialog}
            className="shrink-0"
            title="Voltar para o examinador"
            aria-label="Voltar para o examinador"
            autoFocus
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Examinador</span>
            <X className="h-4 w-4 text-clinical-muted" />
          </CalculatorActionButton>
        </div>

        <div className="mt-3 flex-1 rounded-[2rem] border border-(--clinical-border) bg-(--clinical-surface) p-3 soft-shadow backdrop-blur sm:p-5">
          {"url" in config ? (
            <div className="space-y-2 p-2 text-clinical-text">
              <a
                href={config.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center rounded-md font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
              >
                Abrir estímulo no PDF oficial do NINDS
              </a>
              <p className="text-sm text-clinical-muted">
                Requer internet e abre em uma nova aba ou no navegador do sistema.
              </p>
              <p className="text-sm text-clinical-muted">
                Se o PDF do NINDS estiver indisponível, abra a{" "}
                <a
                  href={nihssPrintablePictures}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-sm font-semibold text-clinical-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
                >
                  folha de estímulos da American Heart Association
                </a>{" "}
                e mostre somente o painel da {config.printablePanel}.
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-center rounded-[1.5rem] bg-white p-2 sm:p-4">
              <img
                src={`${readingCardImg}#reading-sentences-ptbr`}
                alt={config.alt}
                width={config.width}
                height={config.height}
                decoding="async"
                className="h-auto max-h-[max(20rem,calc(100dvh-13rem))] w-auto max-w-full object-contain"
              />
            </div>
          )}
        </div>

        <div className="mt-3 rounded-[1.5rem] border border-(--clinical-border) bg-(--clinical-surface) px-4 py-3 text-xs font-medium leading-relaxed text-clinical-muted shadow-sm">
          Use em tela cheia, com o paciente voltado para a tela. A pontuação e os controles de score
          permanecem no modo examinador.
        </div>
      </div>
    </dialog>
  );
};

export default PatientMode;
