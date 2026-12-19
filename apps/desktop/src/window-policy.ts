import type { Input, MenuItemConstructorOptions } from "electron";

export const MIN_ZOOM_LEVEL = -3;
export const MAX_ZOOM_LEVEL = 5;
const ZOOM_STEP = 0.5;

export type DesktopShortcut =
  | "zoomIn"
  | "zoomOut"
  | "resetZoom"
  | "toggleFullScreen"
  | "quit"
  | "toggleDevTools"
  | "revokeRemoteExecution";

export type ShortcutInput = Pick<
  Input,
  "type" | "key" | "code" | "control" | "meta" | "alt" | "shift" | "isAutoRepeat"
>;

export function nextZoomLevel(current: number, direction: "in" | "out"): number {
  const snapped = Math.round(current / ZOOM_STEP) * ZOOM_STEP;
  const delta = direction === "in" ? ZOOM_STEP : -ZOOM_STEP;
  const next = Math.max(MIN_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, snapped + delta));
  return Object.is(next, -0) ? 0 : next;
}

export function resolveDesktopShortcut(
  input: ShortcutInput,
  packaged: boolean,
): DesktopShortcut | null {
  if (input.type !== "keyDown" || input.alt || input.meta) return null;
  if (input.control) {
    if (input.key === "+" || input.key === "=" || input.code === "NumpadAdd") return "zoomIn";
    if (
      input.key === "-" ||
      input.code === "NumpadSubtract" ||
      (input.shift && input.code === "Minus")
    )
      return "zoomOut";
    if (input.key === "0" || input.code === "Numpad0" || (input.shift && input.code === "Digit0"))
      return "resetZoom";
    if (input.shift && !input.isAutoRepeat && input.key === "F8") return "revokeRemoteExecution";
    const lower = input.key.toLowerCase();
    if (!input.shift && !input.isAutoRepeat && lower === "q") return "quit";
    if (!packaged && input.shift && !input.isAutoRepeat && lower === "i") return "toggleDevTools";
    return null;
  }
  if (!input.shift && !input.isAutoRepeat && input.key === "F11") return "toggleFullScreen";
  if (!packaged && !input.shift && !input.isAutoRepeat && input.key === "F12")
    return "toggleDevTools";
  return null;
}

export function buildApplicationMenuTemplate(options: {
  readonly remote: boolean;
  readonly canCleanLocalData: boolean;
  readonly packaged: boolean;
  readonly onRevokeRemoteExecution: () => void;
  readonly onOpenCleanup: () => void;
  readonly onQuit: () => void;
}): MenuItemConstructorOptions[] {
  return [
    {
      label: "Pluma Health",
      submenu: [
        ...(options.remote
          ? [
              {
                label: "Desativar execução de IA local",
                click: options.onRevokeRemoteExecution,
              },
              { type: "separator" as const },
            ]
          : []),
        {
          label: "Remover dados locais antes de desinstalar…",
          enabled: options.canCleanLocalData,
          click: options.onOpenCleanup,
        },
        { type: "separator" },
        {
          label: "Sair",
          accelerator: "CmdOrCtrl+Q",
          click: options.onQuit,
        },
      ],
    },
    {
      label: "Editar",
      submenu: [
        { label: "Desfazer", role: "undo" },
        { label: "Refazer", role: "redo" },
        { type: "separator" },
        { label: "Recortar", role: "cut" },
        { label: "Copiar", role: "copy" },
        { label: "Colar", role: "paste" },
        { label: "Selecionar tudo", role: "selectAll" },
      ],
    },
    {
      label: "Visualizar",
      submenu: [
        { label: "Tamanho real", role: "resetZoom" },
        { label: "Aumentar zoom", role: "zoomIn" },
        { label: "Reduzir zoom", role: "zoomOut" },
        { type: "separator" },
        { label: "Tela cheia", role: "togglefullscreen" },
        ...(!options.packaged
          ? [
              {
                label: "Ferramentas de desenvolvedor",
                role: "toggleDevTools" as const,
              },
            ]
          : []),
      ],
    },
  ];
}

export function buildCleanupMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: "Pluma Health",
      submenu: [{ label: "Fechar", role: "close" }],
    },
  ];
}
