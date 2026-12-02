const byId = (id) => document.getElementById(id);
const registration = location.pathname === "/cadastro";
const form = byId("credentials");
const feedback = byId("auth-feedback");

if (registration) {
  document.title = "Criar conta · Job Hunter";
  byId("account-title").textContent = "Criar conta";
  form.elements.password.autocomplete = "new-password";
  form.elements.confirmation.disabled = false;
  form.elements.confirmation.required = true;
  byId("confirmation-field").hidden = false;
  byId("submit").textContent = "Criar conta";
  byId("switch-label").textContent = "Já tem conta?";
  byId("switch-link").textContent = "Entrar";
  byId("switch-link").href = "/login";
}

const params = new URLSearchParams(location.search);
if (params.get("senha") === "atualizada") feedback.textContent = "Senha atualizada. Entre com a nova senha.";
if (params.has("google")) {
  feedback.textContent = "A entrada com Google não foi concluída. Tente novamente ou entre com e-mail.";
}

try {
  const response = await fetch("/api/auth/config");
  if (!response.ok) throw new Error();
  const { emailConfirmation, googleEnabled } = await response.json();
  byId("resend").hidden = registration || !emailConfirmation;
  byId("forgot-password").hidden = registration || !emailConfirmation;
  byId("google").hidden = !googleEnabled;
} catch {
  feedback.textContent = "Não foi possível consultar os métodos de entrada.";
}

form.elements.confirmation.addEventListener("input", () => form.elements.confirmation.setCustomValidity(""));
form.elements.password.addEventListener("input", () => form.elements.confirmation.setCustomValidity(""));
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const action = event.submitter?.value === "resend" ? "resend" : registration ? "register" : "login";
  const body = Object.fromEntries(new FormData(form));
  if (registration && body.password !== body.confirmation) {
    form.elements.confirmation.setCustomValidity("As senhas precisam ser iguais.");
    form.elements.confirmation.reportValidity();
    return;
  }
  const buttons = [...form.querySelectorAll("button")];
  feedback.textContent = "";
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const response = await fetch(`/api/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(`${result.error || "Não foi possível continuar."}${result.code ? ` (${result.code})` : ""}`);
    if (result.confirmationRequired) {
      form.elements.password.value = "";
      form.elements.confirmation.value = "";
      feedback.textContent = "Confira sua caixa de entrada e o spam. Abra o link de confirmação e depois entre com seu e-mail.";
      return;
    }
    location.replace("/painel");
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});
