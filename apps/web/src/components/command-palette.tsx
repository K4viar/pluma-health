import { roleHasPermission, type Permission, type Role } from "@pluma/contracts/permissions";
import { Avatar, Dialog, DotCircle } from "@pluma/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpen,
  Calculator,
  CalendarDays,
  ClipboardList,
  FileClock,
  House,
  ListTodo,
  MessageSquare,
  Mic,
  Search,
  Settings,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { listPatients, queryKeys } from "../lib/api";
import { useDebouncedValue } from "../lib/use-debounced-value";
import { calculatorPaletteItems } from "./command-palette-items";
import { Kbd } from "./ui/primitives";

type NavigationTarget = {
  label: string;
  to: string;
  icon: LucideIcon;
  permission?: Permission;
  search?: { new: string };
};

export const navigationGroups: { label: string; links: readonly NavigationTarget[] }[] = [
  {
    label: "Principal",
    links: [
      { label: "Painel", to: "/", icon: House },
      { label: "Agenda", to: "/agenda", icon: CalendarDays, permission: "schedule:read" },
      { label: "Atendimentos", to: "/encounters", icon: ClipboardList, permission: "records:read" },
      { label: "Pacientes", to: "/patients", icon: Users, permission: "patients:read" },
    ],
  },
  {
    label: "Clínica & IA",
    links: [
      {
        label: "Assistente Clínico",
        to: "/chat",
        icon: MessageSquare,
        permission: "clinical:write",
      },
      {
        label: "Microfone",
        to: "/microphone",
        icon: Mic,
        permission: "clinical:write",
      },
      { label: "Biblioteca", to: "/library", icon: BookOpen, permission: "records:read" },
      { label: "MedCalc", to: "/calculators", icon: Calculator, permission: "records:read" },
    ],
  },
  {
    label: "Gestão",
    links: [
      { label: "Pendências", to: "/pending", icon: ListTodo, permission: "records:read" },
      { label: "Auditoria", to: "/audit", icon: FileClock, permission: "audit:read" },
      { label: "Configurações", to: "/settings", icon: Settings },
    ],
  },
];

export const quickCreate: readonly NavigationTarget[] = [
  {
    label: "Atendimento",
    to: "/encounters",
    search: { new: "1" },
    icon: ClipboardList,
    permission: "clinical:write",
  },
  {
    label: "Paciente",
    to: "/patients",
    search: { new: "1" },
    icon: UserPlus,
    permission: "patients:write",
  },
  {
    label: "Agendamento",
    to: "/agenda",
    search: { new: "1" },
    icon: CalendarDays,
    permission: "schedule:write",
  },
];

export function canSeeTarget(role: Role, target: NavigationTarget) {
  return !target.permission || roleHasPermission(role, target.permission);
}

export function targetHref(target: NavigationTarget) {
  return target.search ? `${target.to}?${new URLSearchParams(target.search)}` : target.to;
}

export function useCommandPaletteShortcut(pathname: string | null, role: Role, onOpen: () => void) {
  useEffect(() => {
    if (!pathname) return undefined;
    const onPatientChart = /^\/patients\/[^/]+\/?$/u.test(pathname);
    const onCalculatorDetail =
      /^\/calculators\/[^/]+\/?$/u.test(pathname) &&
      pathname.replace(/\/$/u, "") !== "/calculators/about";
    const localCtrlK =
      onCalculatorDetail || (onPatientChart && roleHasPermission(role, "clinical:write"));

    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.key.toLowerCase() !== "k" ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      )
        return;
      if (!event.shiftKey && localCtrlK) return;
      event.preventDefault();
      onOpen();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pathname, role, onOpen]);
}

type Command = { id: string; label: string; detail?: string; icon: ReactNode; run: () => void };

type CatalogModule = typeof import("@pluma/medcalc-ui/registry/catalog");
// Module-level so the React Compiler never sees the import() expression.
async function loadCatalog(): Promise<CatalogModule> {
  const catalog = await import("@pluma/medcalc-ui/registry/catalog");
  // Exact matches remain available if the optional fuzzy index fails.
  await catalog.loadFuzzySearch().catch(() => {});
  return catalog;
}
const createLabels: Readonly<Record<string, string>> = {
  Atendimento: "Novo atendimento",
  Paciente: "Novo paciente",
  Agendamento: "Novo agendamento",
};

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

export function CommandPalette({ role, onClose }: { role: Role; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const listId = useId();
  const term = query.trim();
  const debouncedTerm = useDebouncedValue(term);
  const canReadClinical = roleHasPermission(role, "records:read");
  const canSearchPatients = roleHasPermission(role, "patients:read") && term.length >= 2;
  const patients = useQuery({
    queryKey: queryKeys.patients(debouncedTerm, 0, 6),
    queryFn: ({ signal }) => listPatients(debouncedTerm, { limit: 6 }, signal),
    enabled: canSearchPatients && term === debouncedTerm,
    retry: false,
  });
  // The calculator catalog loads lazily with the palette (which only mounts
  // when opened), keeping it out of the initial bundle.
  const {
    data: catalog,
    isPending: catalogPending,
    isError: catalogError,
  } = useQuery({
    queryKey: ["calculator-catalog"],
    queryFn: loadCatalog,
    enabled: canReadClinical,
    staleTime: Infinity,
    retry: false,
  });
  const calculatorItems =
    canReadClinical && catalog && term.length >= 2
      ? calculatorPaletteItems(
          catalog.searchCatalog(catalog.CATALOG, { search: term, category: null }).slice(0, 6),
        )
      : [];
  const staticCommand = (target: NavigationTarget, label?: string): Command => {
    const title = label ?? target.label;
    return {
      id: title,
      label: title,
      icon: <target.icon size={17} />,
      run: () => void navigate({ href: targetHref(target) }),
    };
  };
  const filter = (command: Command) => normalize(command.label).includes(normalize(term));

  const groups: { label: string; commands: Command[] }[] = [
    {
      label: "Páginas",
      commands: navigationGroups
        .flatMap((group) => group.links)
        .filter((target) => canSeeTarget(role, target))
        .map((target) => staticCommand(target))
        .filter(filter),
    },
    {
      label: "Calculadoras",
      commands: calculatorItems.map((item) => ({
        id: item.id,
        label: item.label,
        detail: item.detail,
        icon: <Calculator size={17} />,
        run: () =>
          void navigate({
            to: "/calculators/$calculatorId",
            params: { calculatorId: item.calculatorId },
            search: { tool: item.toolId },
          }),
      })),
    },
    {
      label: "Pacientes",
      commands:
        canSearchPatients && term === debouncedTerm
          ? (patients.data?.patients ?? []).map((patient) => ({
              id: `patient-${patient.id}`,
              label: patient.fullName,
              icon: <Avatar name={patient.fullName} className="size-7" />,
              run: () =>
                void navigate({ to: "/patients/$patientId", params: { patientId: patient.id } }),
            }))
          : [],
    },
    {
      label: "Ações",
      commands: quickCreate
        .filter((target) => canSeeTarget(role, target))
        .map((target) => staticCommand(target, createLabels[target.label]))
        .filter(filter),
    },
  ];
  const commands = groups.flatMap((group) => group.commands);
  const activeIndex = Math.max(
    0,
    commands.findIndex((command) => command.id === selection),
  );
  const activeCommand = commands[activeIndex];
  const activeOptionId = activeCommand ? `${listId}-${activeIndex}` : undefined;
  const waiting =
    (canSearchPatients && (term !== debouncedTerm || patients.isFetching)) ||
    (canReadClinical && term.length >= 2 && catalogPending);
  const searchError = canSearchPatients && term === debouncedTerm && patients.isError;

  useEffect(() => {
    if (activeOptionId)
      document.getElementById(activeOptionId)?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId]);

  function execute(command: Command) {
    onClose();
    command.run();
  }

  return (
    <Dialog open onClose={onClose} title="Busca global">
      <div className="flex items-center gap-3 border-b border-clinical-border px-5 py-2">
        {waiting ? (
          <DotCircle
            animation="search"
            size={20}
            decorative
            className="shrink-0 text-clinical-primary"
          />
        ) : (
          <Search aria-hidden="true" size={19} className="shrink-0 text-clinical-muted" />
        )}
        <input
          role="combobox"
          aria-label="Buscar páginas, pacientes, calculadoras e ações"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          data-dialog-initial-focus
          placeholder="Buscar páginas, pacientes, calculadoras e ações…"
          value={query}
          className="min-h-11 min-w-0 flex-1 rounded-md px-2 text-base outline-none placeholder:text-clinical-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-clinical-primary"
          onChange={(event) => {
            setQuery(event.target.value);
            setSelection(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!commands.length) return;
              const step = event.key === "ArrowDown" ? 1 : -1;
              setSelection(
                commands[(activeIndex + step + commands.length) % commands.length]?.id ?? null,
              );
            } else if (event.key === "Enter" && activeCommand) {
              event.preventDefault();
              execute(activeCommand);
            }
          }}
        />
      </div>
      {term.length === 1 && roleHasPermission(role, "patients:read") && commands.length ? (
        <output className="block border-b border-clinical-border px-5 py-2 text-xs text-clinical-muted">
          {canReadClinical
            ? "Digite ao menos 2 letras para buscar pacientes e calculadoras."
            : "Digite ao menos 2 letras para buscar pacientes."}
        </output>
      ) : null}
      {/* eslint-disable jsx-a11y/prefer-tag-over-role -- The command palette uses rich grouped options with icons and active-descendant keyboard navigation. */}
      <div
        id={listId}
        role="listbox"
        aria-label="Resultados da busca"
        hidden={!commands.length}
        className="max-h-[min(50dvh,24rem)] overflow-auto p-2"
      >
        {groups
          .filter((group) => group.commands.length)
          .map((group) => (
            <fieldset
              key={group.label}
              aria-label={group.label}
              className="m-0 min-w-0 border-0 p-0"
            >
              <p
                aria-hidden="true"
                className="px-3 pt-2.5 pb-1 font-mono text-[10px] font-medium tracking-[0.12em] text-clinical-muted uppercase"
              >
                {group.label}
              </p>
              {group.commands.map((command) => {
                const index = commands.indexOf(command);
                const selected = index === activeIndex;
                return (
                  <button
                    key={command.id}
                    type="button"
                    tabIndex={-1}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={selected}
                    className={`flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm transition-[background-color,color] duration-[var(--motion-duration-fast)] lg:min-h-9 ${selected ? "bg-clinical-primary/10 text-clinical-primary" : "text-clinical-text hover:bg-clinical-surface-subtle"}`}
                    onMouseEnter={() => setSelection(command.id)}
                    onClick={() => execute(command)}
                  >
                    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center">
                      {command.icon}
                    </span>
                    <span className="min-w-0 break-words">
                      {command.label}
                      {command.detail ? (
                        <span className="block text-xs text-clinical-muted">{command.detail}</span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </fieldset>
          ))}
      </div>
      {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
      {waiting ? (
        <output className="sr-only" aria-live="polite">
          Buscando…
        </output>
      ) : searchError ? (
        <div className="flex items-center gap-3 px-5 py-3 text-sm text-clinical-muted">
          <span role="alert">Não foi possível buscar pacientes.</span>
          <button
            type="button"
            className="font-medium text-clinical-primary underline-offset-2 hover:underline"
            onClick={() => void patients.refetch()}
          >
            Tentar novamente
          </button>
        </div>
      ) : canReadClinical && term.length >= 2 && catalogError ? (
        <output className="block px-5 py-3 text-sm text-clinical-muted">
          Não foi possível buscar calculadoras.
        </output>
      ) : !commands.length ? (
        <output className="block px-5 py-3 text-sm text-clinical-muted">
          {term.length === 1 && roleHasPermission(role, "patients:read")
            ? canReadClinical
              ? "Digite ao menos 2 letras para buscar pacientes e calculadoras."
              : "Digite ao menos 2 letras para buscar pacientes."
            : "Nenhum resultado encontrado."}
        </output>
      ) : null}
      <div className="hidden items-center gap-4 border-t border-clinical-border px-5 py-2 text-xs text-clinical-muted md:flex">
        <span className="inline-flex items-center gap-1.5">
          <Kbd>↑ ↓</Kbd> navegar
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>Enter</Kbd> abrir
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>Esc</Kbd> fechar
        </span>
      </div>
    </Dialog>
  );
}
