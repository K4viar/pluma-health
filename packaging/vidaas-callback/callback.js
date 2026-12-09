const params = new URLSearchParams(location.search);
const status = document.getElementById("status");
const panel = document.getElementById("credential-panel");
const field = document.getElementById("credential");
const copy = document.getElementById("copy");

// Strip sensitive parameters even for invalid or cancelled authorizations.
history.replaceState(null, "", location.pathname);
const values = [...params.getAll("credentialId"), ...params.getAll("CredentialId")];
const codes = params.getAll("code"),
  states = params.getAll("state");
if (
  !values.length &&
  codes.length === 1 &&
  states.length === 1 &&
  /^[A-Za-z0-9_-]{43}$/u.test(states[0]) &&
  /^[A-Za-z0-9_-]{1,200}$/u.test(codes[0])
)
  values.push(states[0] + "." + codes[0]);
if (
  values.length === 1 &&
  !(codes.length && params.has("credentialId")) &&
  !(codes.length && params.has("CredentialId")) &&
  /^(?:[A-Za-z0-9_-]{1,200}|[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,200})$/u.test(values[0]) &&
  ![...params.keys()].some((key) => key.toLowerCase() === "error")
) {
  field.value = values[0];
  panel.hidden = false;
  status.textContent = "Identificador recebido. A assinatura será verificada pela Pluma.";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = "Identificador copiado. Volte à Pluma.";
    } catch {
      field.focus();
      field.select();
      status.textContent = "Copie manualmente o identificador selecionado.";
    }
  });
}
