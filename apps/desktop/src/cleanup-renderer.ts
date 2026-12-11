declare const plumaCleanup: {
  submit: (selection: string[]) => void;
  cancel: () => void;
  onEstimate: (callback: (estimates: (number | null)[] | null) => void) => void;
  onProgress: (callback: (completed: number, total: number) => void) => void;
};

const form = document.querySelector<HTMLFormElement>("#cleanup")!;
const warning = document.querySelector<HTMLElement>("#warning")!;
const proceed = document.querySelector<HTMLButtonElement>("#continue")!;
const selected = () => new FormData(form).getAll("category").map(String);
const categories = ["ai", "cache", "settings", "backups", "clinical"];
let estimates: (number | null)[] | null = null;
const formatSize = (bytes: number) =>
  bytes >= 1e9
    ? (bytes / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " GB"
    : bytes >= 1e6
      ? (bytes / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " MB"
      : bytes >= 1e3
        ? (bytes / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " KB"
        : bytes.toLocaleString("pt-BR") + " B";
const summary = document.querySelector<HTMLElement>("#estimate")!;
const progress = document.querySelector<HTMLProgressElement>("#progress")!;
const cleanupStatus = document.querySelector<HTMLElement>("#status")!;
function updateEstimate() {
  const choices = selected();
  const mask = categories.reduce(
    (bits, category, index) => (choices.includes(category) ? bits | (1 << index) : bits),
    0,
  );
  const bytes = estimates?.[mask];
  summary.textContent = !choices.length
    ? "Nenhum dado selecionado."
    : typeof bytes === "number"
      ? "Espaço estimado a liberar: " + formatSize(bytes)
      : "Espaço estimado: calculando ou indisponível.";
}
plumaCleanup.onEstimate((values) => {
  estimates = values;
  for (const [index, category] of categories.entries()) {
    const field = document.querySelector<HTMLElement>(`[data-size="${category}"]`);
    const bytes = estimates?.[1 << index];
    if (field)
      field.textContent = typeof bytes === "number" ? formatSize(bytes) : "Não foi possível medir";
  }
  updateEstimate();
});
plumaCleanup.onProgress((completed, total) => {
  for (const input of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button"))
    input.disabled = true;
  progress.hidden = false;
  if (total > 0) {
    progress.max = total;
    progress.value = completed;
  }
  cleanupStatus.textContent = total
    ? `Removendo arquivos: ${completed} de ${total} grupos.`
    : "Verificando arquivos e cofres...";
});

form.addEventListener("change", () => {
  const choices = selected();
  warning.hidden = !choices.includes("clinical") && !choices.includes("backups");
  proceed.textContent = choices.length ? "Continuar com a limpeza" : "Continuar preservando dados";
  updateEstimate();
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  plumaCleanup.submit(selected());
});
document
  .querySelector<HTMLButtonElement>("#cancel")!
  .addEventListener("click", () => plumaCleanup.cancel());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") plumaCleanup.cancel();
});
