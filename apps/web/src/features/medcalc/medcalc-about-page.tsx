import { parseHubSearch, parseHubReturn } from "@medsuite/medcalc-ui";
import { Link, useLocation } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";

export function MedCalcAboutPage() {
  const state = useLocation({ select: (location) => location.state });
  const hubReturn = parseHubReturn(state.hubReturn);

  return (
    <section
      className="mx-auto max-w-3xl space-y-4 text-clinical-text"
      aria-labelledby="medcalc-about-title"
    >
      <Link
        to="/calculators"
        search={parseHubSearch(state.hubAboutSearch ?? hubReturn?.search ?? {})}
        state={{ hubReturn, hubFocusId: state.hubFocusId }}
        className="inline-flex min-h-11 items-center gap-1 rounded-md text-sm font-semibold text-sage-800 dark:text-sage-200"
      >
        <ChevronLeft size={18} aria-hidden="true" />
        Voltar às calculadoras
      </Link>
      <h1
        id="medcalc-about-title"
        className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] sm:text-3xl"
      >
        Sobre o MedCalc
      </h1>
      <div className="soft-shadow space-y-4 rounded-xl border border-clinical-border bg-clinical-surface p-5 leading-relaxed text-clinical-muted">
        <p>
          Os cálculos são determinísticos. O motor escrito em Lean 4 executa nativamente no servidor
          do Pluma Health Desktop (Electron) enquanto a sessão estiver conectada, sem execução em
          WebAssembly nem modo offline no navegador.
        </p>
        <p>
          Favoritas, histórico de calculadoras e tema ficam no navegador. As preferências guardam
          apenas identificadores de ferramentas, horários de acesso e o modo de exibição.
        </p>
        <p>
          As calculadoras apoiam a avaliação clínica. Use os resultados junto aos dados do paciente,
          às referências do instrumento e ao seu julgamento clínico.
        </p>
      </div>
    </section>
  );
}
