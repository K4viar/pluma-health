declare const plumaCleanup: { submit: (selection: string[]) => void; cancel: () => void };

const form = document.querySelector<HTMLFormElement>("#cleanup")!;
const warning = document.querySelector<HTMLElement>("#warning")!;
const proceed = document.querySelector<HTMLButtonElement>("#continue")!;
const selected = () => new FormData(form).getAll("category").map(String);

form.addEventListener("change", () => {
  const choices = selected();
  warning.hidden = !choices.includes("clinical") && !choices.includes("backups");
  proceed.textContent = choices.length ? "Continuar com a limpeza" : "Continuar preservando dados";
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
