import { useNavigate } from "@tanstack/react-router";
import { lazy, useRef } from "react";
import { SlidingIndicator } from "@pluma/ui";
import { Button } from "../../components/ui/primitives";
import { LazySection } from "../../components/lazy-section";
import { useLibraryAccess } from "./library-controls";
import { CardsSkeleton } from "../ui-feedback";

// Sections (templates pull the Tiptap editor, knowledge pulls OCR) load on
// demand, preloaded on tab hover or focus. The active section lives in the
// URL (?section=) so back/forward and direct links preserve it; each section
// owns its single create action.
const sectionLoaders = {
  protocols: () => import("./rx-protocols-section"),
  templates: () => import("./templates-section"),
  letterheads: () => import("./letterheads-section"),
  prompts: () => import("./prompts-section"),
  memories: () => import("./memories-section"),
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
const MemoriesSection = lazy(async () => ({
  default: (await sectionLoaders.memories()).MemoriesSection,
}));
const KnowledgeSection = lazy(async () => ({
  default: (await sectionLoaders.knowledge()).KnowledgeSection,
}));

const sections = [
  { id: "templates", label: "Modelos", component: TemplatesSection },
  { id: "protocols", label: "Protocolos Rx", component: RxProtocolsSection },
  { id: "letterheads", label: "Timbrados", component: LetterheadsSection },
  { id: "prompts", label: "Prompts", component: PromptsSection },
  { id: "memories", label: "Memórias", component: MemoriesSection },
  { id: "knowledge", label: "Bases de conhecimento", component: KnowledgeSection },
] as const;

export type LibrarySectionId = (typeof sections)[number]["id"];
export type LibraryCreateIntent = "document-template" | "knowledge-base";

const createSection: Record<LibraryCreateIntent, LibrarySectionId> = {
  "document-template": "templates",
  "knowledge-base": "knowledge",
};

export function LibraryHubPage({
  section,
  createIntent,
}: {
  section: LibrarySectionId | undefined;
  createIntent: LibraryCreateIntent | undefined;
}) {
  const { canWrite } = useLibraryAccess();
  const navigate = useNavigate();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // A create deep link names its section; otherwise Modelos is the landing
  // section. There is no overview duplicating the tabs.
  const active: LibrarySectionId =
    (createIntent ? createSection[createIntent] : undefined) ?? section ?? "templates";
  const Component = sections.find((item) => item.id === active)?.component ?? TemplatesSection;
  const select = (id: LibrarySectionId) => {
    void navigate({ to: "/library", search: { section: id } });
  };
  const closeCreate = () => {
    if (!createIntent) return;
    void navigate({
      to: "/library",
      search: { section: active },
      replace: true,
    });
  };
  const onTabKeyDown = (event: React.KeyboardEvent, index: number) => {
    const last = sections.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    tabRefs.current[next]?.focus();
    const target = sections[next];
    if (target) select(target.id);
  };

  return (
    <div className="grid gap-5 text-clinical-text">
      <header>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Biblioteca clínica
        </h1>
      </header>
      <div
        role="tablist"
        aria-label="Seções da biblioteca"
        className="relative flex gap-1 overflow-x-auto border-b border-clinical-border pb-2 max-lg:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
      >
        <SlidingIndicator activeKey={active} className="rounded-md bg-clinical-surface-subtle" />
        {sections.map(({ id, label }, index) => (
          <Button
            key={id}
            data-slide-key={id}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            role="tab"
            id={`library-tab-${id}`}
            aria-selected={active === id}
            aria-controls={`library-panel-${id}`}
            tabIndex={active === id ? 0 : -1}
            variant="ghost"
            className={`relative z-10 shrink-0 whitespace-nowrap ${active === id ? "font-semibold text-clinical-primary" : ""}`}
            onClick={() => select(id)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
            onMouseEnter={() => void sectionLoaders[id]().catch(() => {})}
            onFocus={() => void sectionLoaders[id]().catch(() => {})}
          >
            {label}
          </Button>
        ))}
      </div>
      <div role="tabpanel" id={`library-panel-${active}`} aria-labelledby={`library-tab-${active}`}>
        <LazySection resetKey={active} fallback={<CardsSkeleton label="Carregando seção" />}>
          <Component
            createOpen={Boolean(canWrite && createIntent && createSection[createIntent] === active)}
            closeCreate={closeCreate}
          />
        </LazySection>
      </div>
    </div>
  );
}
