# Pluma Health design system

Pluma Health's visual language aims for **swift clinical stillness** — human, quiet, and sharp.
The interactive reference sheet lives at [pluma-design-sheet.html](../design/pluma-design-sheet.html),
and `@medsuite/design-tokens` ([index.ts](../../packages/design-tokens/src/index.ts)) is the single
source of truth for color, radius, spacing, typography, motion, and brandmark geometry across Web,
Electron, and Android.

## Principles and boundaries

- **Quiet paper hierarchy**: Daytime mode pairs a warm stone workspace canvas with crisp pure-paper
  clinical sheets and warm carbon ink. Night mode pairs low-chroma warm obsidian with quiet slate
  surfaces and warm alabaster ink. Avoid raw Tailwind `slate-*`/`gray-*`/`red-*` utilities in UI
  components; consume `--clinical-*` tokens so light, dark, and print surfaces stay aligned.
- **Tactile paper grain**: The Web/Electron background carries a static, low-opacity fractal-noise
  paper grain overlay to soften large bright or dark canvases during long clinical sessions. It must
  remain non-animated (zero scroll/GPU repaints) and is disabled in `.performance-mode` and
  `@media print`.
- **Clinical authority vs. AI boundary**: Deep Pluma teal (calm sage in dark mode) is reserved for
  clinician-owned commits, primary focus, and confirmed state. Muted iris/periwinkle is reserved for
  AI Scribe, voice proposals, and assistant surfaces so clinicians distinguish machine drafts from
  signed clinical facts at a glance.
- **Offline typography roles**:
  - `Newsreader` (serif): Calm human landmarks — brand lockup, auth/vault gates, top-level view
    headings, and printed clinical document headers.
  - `Inter` (sans): Primary interface, clinical notes, forms, and dense scannable lists.
  - `IBM Plex Mono` (mono, `tabular-nums`): Vitals, labs, doses, MedCalc outputs, audit hashes, and
    keyboard shortcut keycaps.
  - Web fonts are bundled locally inside `apps/web/src/assets/fonts/` so Electron, LAN, Tailscale,
    and QR mobile sessions work 100% offline with zero external CDN requests.
- **Sharp geometry, tight rhythm & snappy motion**: Tight corner hierarchy (`4px` keycaps/tags,
  `6px` controls, `10px` panels, `12px` dialogs, `999px` status pills), `1px` hairline borders,
  a compact clinical spacing scale capped at `16px` for workspace gutters (`4px` micro, `8px`
  control/field gaps, `12px` panel padding and inter-card rhythm, `16px` page gutters), and crisp
  `55ms` press-down / `120ms` release tactile transitions without bouncy springs on clinical
  controls.
