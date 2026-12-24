import { DropdownMenu, DropdownMenuItem, Skeleton } from "@pluma/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import {
  ArrowRight,
  BookOpen,
  FileText,
  PanelsTopLeft,
  Pill,
  Plus,
  ScrollText,
} from "lucide-react";
import { lazy, useState } from "react";
import { Button } from "../../components/ui/primitives";
import { LazySection } from "../../components/lazy-section";
import { listLibrarySummary } from "../../lib/api/library";
import { LibraryError, useLibraryAccess, useLibraryKey } from "./library-controls";
import { CardsSkeleton } from "../ui-feedback";

// Sections (templates pull the Tiptap editor, knowledge pulls OCR) load on
// demand, preloaded on nav/card hover or focus.
const sectionLoaders = {
  protocols: () => import("./rx-protocols-section"),
  templates: () => import("./templates-section"),
  letterheads: () => import("./letterheads-section"),
  prompts: () => import("./prompts-section"),
  knowledge: () => import("./knowledge-section"),
} as const;
const RxProtocolsSection = lazy(async () => ({
  default: (await sectionLoaders.protocols()).RxProtocolsSection,
}));
const TemplatesSection = lazy(async () => ({
  default: (await sectionLoaders.templates()).TemplatesSection,
}));
const LetterheadsSection = lazy(async () => ({
  default: (await sectionLoaders.letterheads()).LetterheadsSection,
}));
const PromptsSection = lazy(async () => ({
  default: (await sectionLoaders.prompts()).PromptsSection,
}));
const KnowledgeSection = lazy(async () => ({
  default: (await sectionLoaders.knowledge()).KnowledgeSection,
}));

const sections = [
  {
    id: "protocols",
    label: "Protocolos Rx",
    title: "Protocolos e anotações de prescrição",
    action: null,
    icon: Pill,
    component: RxProtocolsSection,
  },
  {
    id: "templates",
    label: "Modelos",
    title: "Modelos de documento",
    action: "Criar modelo de documento",
    icon: FileText,
    component: TemplatesSection,
  },
  {
    id: "letterheads",
    label: "Timbrados",
    title: "Timbrados",
    action: "Criar timbrado",
    icon: ScrollText,
    component: LetterheadsSection,
  },
  {
    id: "prompts",
    label: "Prompts",
    title: "Prompts e memórias",
    action: "Criar prompt",
    icon: PanelsTopLeft,
    component: PromptsSection,
  },
  {
    id: "knowledge",
    label: "Bases de conhecimento",
    title: "Bases de conhecimento",
    action: "Adicionar base de conhecimento",
    icon: BookOpen,
    component: KnowledgeSection,
  },
] as const;

type Section = (typeof sections)[number]["id"];

export function LibraryHubPage() {
  const { canWrite } = useLibraryAccess();
  const key = useLibraryKey();
  const summary = useQuery({ queryKey: [...key, "summary"], queryFn: listLibrarySummary });
  const router = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const params = new URL(href, window.location.origin);
  const newItem = params.searchParams.get("new");
  const fromUrl =
    newItem === "document-template"
      ? "templates"
      : newItem === "knowledge-base"
        ? "knowledge"
        : undefined;
  const [selected, setSelected] = useState<Section | "overview">(() => fromUrl ?? "overview");
  const [create, setCreate] = useState<Section>();
  const active = fromUrl ?? selected;
  const Component = sections.find((section) => section.id === active)?.component;
  const clearUrlCreate = () => {
    if (!fromUrl) return;
    params.searchParams.delete("new");
    router.history.replace(params.pathname + params.search + params.hash);
  };
  const select = (id: Section | "overview") => {
    setSelected(id);
    setCreate(undefined);
    clearUrlCreate();
  };
  const closeCreate = () => {
    setCreate(undefined);
    clearUrlCreate();
  };

  return (
    <div className="grid gap-5 text-clinical-text">
      <header className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
        <div>
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Biblioteca clínica
          </h1>
          <p className="mt-1 text-sm text-clinical-muted">
            Modelos, timbrados e referências para o trabalho da clínica.
          </p>
        </div>
        {canWrite ? (
          <DropdownMenu
            label="Criar"
            className="sm:right-0 sm:left-auto"
            triggerClassName="btn-primary flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium"
            trigger={
              <>
                <Plus size={17} aria-hidden="true" />
                Criar
              </>
            }
          >
            {sections
              .filter((section) => section.action !== null)
              .map((section) => (
                <DropdownMenuItem
                  key={section.id}
                  onClick={() => {
                    select(section.id);
                    setCreate(section.id);
                  }}
                >
                  {section.action}
                </DropdownMenuItem>
              ))}
          </DropdownMenu>
        ) : null}
      </header>
      <nav
        aria-label="Seções da biblioteca"
        className="flex gap-1 overflow-x-auto border-b border-clinical-border pb-2"
      >
        {[{ id: "overview", label: "Visão geral" } as const, ...sections].map(({ id, label }) => (
          <Button
            key={id}
            variant="ghost"
            aria-current={active === id ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap ${active === id ? "bg-clinical-surface-subtle font-semibold text-clinical-primary" : ""}`}
            onClick={() => select(id)}
            onMouseEnter={() => {
              if (id !== "overview") void sectionLoaders[id]().catch(() => {});
            }}
            onFocus={() => {
              if (id !== "overview") void sectionLoaders[id]().catch(() => {});
            }}
          >
            {label}
          </Button>
        ))}
      </nav>
      {Component ? (
        <LazySection resetKey={active} fallback={<CardsSkeleton label="Carregando seção" />}>
          <Component
            createOpen={canWrite && (create === active || fromUrl === active)}
            closeCreate={closeCreate}
          />
        </LazySection>
      ) : (
        <section aria-label="Visão geral" className="grid gap-3">
          <LibraryError
            error={summary.error}
            message="Não foi possível carregar o resumo da biblioteca."
            onRetry={() => void summary.refetch()}
          />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sections.map(({ id, title, icon: Icon }) => {
              const count =
                id === "protocols"
                  ? undefined
                  : id === "prompts"
                    ? summary.data
                      ? summary.data.prompts + summary.data.memories
                      : undefined
                    : summary.data?.[id];
              const currentDefault =
                id === "templates"
                  ? summary.data?.defaultTemplate
                  : id === "letterheads"
                    ? summary.data?.defaultLetterhead
                    : null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => select(id)}
                  onMouseEnter={() => void sectionLoaders[id]().catch(() => {})}
                  onFocus={() => void sectionLoaders[id]().catch(() => {})}
                  className="group grid min-h-32 content-start gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4 text-left transition-colors hover:border-clinical-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="rounded-lg bg-clinical-surface-subtle p-2.5 text-clinical-primary">
                      <Icon size={20} aria-hidden="true" />
                    </span>
                    <ArrowRight
                      size={17}
                      className="text-clinical-muted group-hover:text-clinical-primary"
                      aria-hidden="true"
                    />
                  </span>
                  <span className="grid gap-1">
                    <span className="font-semibold">{title}</span>
                    {count !== undefined ? (
                      <span className="text-sm text-clinical-muted">
                        {`${count} ${count === 1 ? "item" : "itens"}`}
                      </span>
                    ) : summary.isPending && id !== "protocols" ? (
                      <Skeleton className="h-4 w-16" />
                    ) : null}
                    {currentDefault ? (
                      <span className="text-sm text-clinical-muted">{currentDefault} · Padrão</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-sm text-clinical-muted">
            Protocolos Rx também estão disponíveis na aba Receitas do prontuário do paciente.
          </p>
          <Link
            className="w-fit rounded text-sm text-clinical-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
            to="/library/prompts"
          >
            Abrir página de prompts salvos
          </Link>
        </section>
      )}
    </div>
  );
}
