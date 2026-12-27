import { clinicalSectionLabel } from "@pluma/shared/rich-text";
import { scribeReviewRange } from "@pluma/client-runtime/acoustic-review";
import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { EditorContent, Mark, useEditor, type JSONContent } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { useLayoutEffect, useRef } from "react";
import type { EncounterAudioReview } from "./encounter-audio-review";

const AudioPointMark = Mark.create({
  name: "reviewPoint",
  addAttributes: () => ({ id: { default: "" } }),
  renderHTML({ mark }) {
    return [
      "button",
      {
        type: "button",
        "data-review-point": mark.attrs["id"],
        title: "Revisar trecho de áudio",
        class:
          "rounded-sm bg-clinical-warning-surface px-0.5 text-clinical-warning-ink underline decoration-dotted underline-offset-2 hover:bg-clinical-warning/20 focus-visible:outline-2 focus-visible:outline-clinical-primary",
      },
      0,
    ];
  },
});

function draftDocument(draft: ScribeDraftProposal, review: EncounterAudioReview): JSONContent {
  const blocks: JSONContent[] = [];
  // An uncertain passage is reviewable evidence, never an insertable section.
  const preview = new Map(Object.entries(draft.sections));
  for (const claim of draft.grounding?.claims ?? []) {
    if (claim.status !== "held" || claim.reason !== "acoustic_uncertainty") continue;
    if (!preview.has(claim.section)) preview.set(claim.section, claim.text);
  }
  for (const [section, text] of preview) {
    if (!text.trim()) continue;
    const fragments: JSONContent[] = [];
    const fieldButtons: JSONContent[] = [];
    const matches = (draft.pendingReview ?? [])
      .flatMap((item) => {
        const entry = review.known.get(item.uncertaintyId);
        if (
          !review.available ||
          !entry ||
          (entry.point.status && entry.point.status !== "open") ||
          item.targetPath !== section
        )
          return [];
        const range = scribeReviewRange(text, entry.point, entry.text);
        const label = entry.point.surfaceText || "Possível omissão";
        const marks = [{ type: "reviewPoint", attrs: { id: item.uncertaintyId } }];
        if (!range) {
          fieldButtons.push({ type: "text", text: " " }, { type: "text", text: label, marks });
          return [];
        }
        return [{ ...range, label, marks }];
      })
      .toSorted((a, b) => a.from - b.from);
    let cursor = 0;
    for (const { from, to, marks, label } of matches) {
      if (from < cursor) {
        fieldButtons.push({ type: "text", text: " " }, { type: "text", text: label, marks });
        continue;
      }
      if (from > cursor) fragments.push({ type: "text", text: text.slice(cursor, from) });
      fragments.push({ type: "text", text: text.slice(from, to) || label, marks });
      cursor = to;
    }
    if (cursor < text.length) fragments.push({ type: "text", text: text.slice(cursor) });
    blocks.push(
      {
        type: "heading",
        attrs: { level: 4 },
        content: [{ type: "text", text: clinicalSectionLabel(section) }, ...fieldButtons],
      },
      { type: "paragraph", content: fragments },
    );
  }
  return { type: "doc", content: blocks };
}

export function ScribeReviewDocument({
  draft,
  review,
}: {
  draft: ScribeDraftProposal;
  review: EncounterAudioReview;
}) {
  const onOpen = useRef(review.open);
  useLayoutEffect(() => {
    onOpen.current = review.open;
  }, [review.open]);
  const doc = draftDocument(draft, review);
  const serialized = JSON.stringify(doc);
  const editor = useEditor(
    {
      extensions: [StarterKit, AudioPointMark],
      editable: false,
      content: doc,
      editorProps: {
        attributes: {
          "aria-label": "Rascunho de anamnese",
          class:
            "grid gap-1 whitespace-pre-wrap break-words text-sm [&_h4]:mt-2 [&_h4]:font-semibold",
        },
        handleDOMEvents: {
          click(_view, event) {
            const id =
              event.target instanceof Element
                ? event.target
                    .closest("button[data-review-point]")
                    ?.getAttribute("data-review-point")
                : null;
            if (!id) return false;
            onOpen.current(id);
            return true;
          },
        },
      },
    },
    [serialized],
  );
  return (
    <EditorContent
      editor={editor}
      data-testid="scribe-review-document"
      className="[&_.ProseMirror]:min-h-0"
    />
  );
}
