import { roleHasPermission, type Permission, type Role } from "@medsuite/contracts/permissions";
import { Avatar, Dialog, DotCircle, usePerformanceMode } from "@medsuite/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpen,
  Calculator,
  CalendarDays,
  ClipboardList,
  FileClock,
  FilePlus2,
  Gauge,
  HelpCircle,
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
      { label: "Início", to: "/", icon: House },
      { label: "Agenda", to: "/agenda", icon: CalendarDays },
      { label: "Atendimentos", to: "/encounters", icon: ClipboardList },
      { label: "Pacientes", to: "/patients", icon: Users, permission: "records:read" },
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
      { label: "Biblioteca", to: "/library", icon: BookOpen },
      { label: "Calculadoras", to: "/calculators", icon: Calculator },
    ],
  },
  {
    label: "Gestão",
    links: [
      { label: "Pendências", to: "/pending", icon: ListTodo },
      { label: "Auditoria", to: "/audit", icon: FileClock, permission: "audit:read" },
      { label: "Configurações", to: "/settings", icon: Settings, permission: "settings:read" },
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
    permission: "clinical:write",
  },
  {
    label: "Modelo de documento",
    to: "/library",
    search: { new: "document-template" },
    icon: FilePlus2,
    permission: "clinical:write",
  },
  {
    label: "Base de conhecimento",
    to: "/library",
    search: { new: "knowledge-base" },
    icon: BookOpen,
    permission: "clinical:write",
  },
  {
    label: "Chat no Assistente",
    to: "/chat",
    search: { new: "1" },
    icon: MessageSquare,
    permission: "clinical:write",
  },
];

export function canSeeTarget(role: Role, target: NavigationTarget) {
  return !target.permission || roleHasPermission(role, target.permission);
}

export function targetHref(target: NavigationTarget) {
  return target.search ? `${target.to}?${new URLSearchParams(target.search)}` : target.to;
}

export function useCommandPaletteShortcut(pathname: string | null, onOpen: () => void) {
  useEffect(() => {
    if (!pathname) return undefined;
    const localShortcut =
      /^\/patients\/[^/]+\/?$/u.test(pathname) ||
      (/^\/calculators\/[^/]+\/?$/u.test(pathname) &&
        pathname.replace(/\/$/u, "") !== "/calculators/about");
    if (localShortcut) return undefined;

    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "k" ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      )
        return;
      event.preventDefault();
      onOpen();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pathname, onOpen]);
}

type Command = { id: string; label: string; icon: ReactNode; run: () => void };
const createLabels: Readonly<Record<string, string>> = {
  Atendimento: "Novo atendimento",
  Paciente: "Novo paciente",
  Agendamento: "Novo agendamento",
  "Modelo de documento": "Novo modelo de documento",
  "Base de conhecimento": "Nova base de conhecimento",
  "Chat no Assistente": "Nova conversa no Assistente",
};

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

export function CommandPalette({
  role,
  onClose,
  onHelp,
}: {
  role: Role;
  onClose: () => void;
  onHelp: () => void;
}) {
  const navigate = useNavigate();
  const performanceMode = usePerformanceMode();
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const listId = useId();
  const term = query.trim();
  const debouncedTerm = useDebouncedValue(term);
  const canSearchPatients = roleHasPermission(role, "records:read") && term.length >= 2;
  const patients = useQuery({
    queryKey: queryKeys.patients(debouncedTerm, 0, 6),
    queryFn: () => listPatients(debouncedTerm, { limit: 6 }),
    enabled: canSearchPatients && term === debouncedTerm,
    retry: false,
  });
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
    {
      label: "Preferências",
      commands: [
        {
          id: "performance",
          label: `Modo performance · ${performanceMode.enabled ? "desativar" : "ativar"}`,
          icon: <Gauge size={17} />,
          run: () => performanceMode.setEnabled(!performanceMode.enabled),
        },
        {
          id: "help",
          label: "Reexibir guias e dicas",
          icon: <HelpCircle size={17} />,
          run: onHelp,
        },
      ].filter(filter),
    },
  ];
  const commands = groups.flatMap((group) => group.commands);
  const activeIndex = Math.max(
    0,
    commands.findIndex((command) => command.id === selection),
  );
  const activeCommand = commands[activeIndex];
  const activeOptionId = activeCommand ? `${listId}-${activeIndex}` : undefined;
  const waiting = canSearchPatients && (term !== debouncedTerm || patients.isFetching);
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
          aria-label="Buscar páginas, pacientes e ações"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          data-dialog-initial-focus
          placeholder="Buscar páginas, pacientes e ações…"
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
                    className={`flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm transition-[background-color,color] duration-[var(--motion-duration-fast)] md:min-h-9 ${selected ? "bg-clinical-primary/10 text-clinical-primary" : "text-clinical-text hover:bg-clinical-surface-subtle"}`}
                    onClick={() => execute(command)}
                  >
                    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center">
                      {command.icon}
                    </span>
                    <span className="min-w-0 break-words">{command.label}</span>
                  </button>
                );
              })}
            </fieldset>
          ))}
      </div>
      {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
      {waiting || searchError || !commands.length ? (
        <output className="flex items-center gap-2.5 px-5 py-3 text-sm text-clinical-muted">
          {waiting ? (
            <>
              <DotCircle
                animation="search"
                size={18}
                decorative
                className="text-clinical-primary"
              />
              <span>Buscando pacientes…</span>
            </>
          ) : searchError ? (
            "Não foi possível buscar pacientes."
          ) : (
            "Nenhum resultado encontrado."
          )}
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
