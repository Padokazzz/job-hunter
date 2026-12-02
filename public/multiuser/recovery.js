const requestForm = document.querySelector("#request-code");
const codeForm = document.querySelector("#validate-code");
const passwordForm = document.querySelector("#new-password");
const feedback = document.querySelector("#auth-feedback");
let acceptedCode;

function show(step, message = "") {
  for (const form of [requestForm, codeForm, passwordForm]) form.hidden = form !== step;
  feedback.textContent = message;
  step.querySelector("input").focus();
}

function extractCode(raw) {
  const value = raw.trim();
  if (/^[A-Za-z0-9_-]{8,512}$/.test(value)) return value;
  if (URL.canParse(value)) {
    const url = new URL(value);
    if (url.protocol === "https:" && url.searchParams.get("mode") === "resetPassword") {
      return url.searchParams.get("oobCode") ?? "";
    }
  }
  return "";
}

async function submit(form, suffix, data, onSuccess) {
  const buttons = [...form.querySelectorAll("button")];
  buttons.forEach((button) => { button.disabled = true; });
  feedback.textContent = "";
  try {
    const response = await fetch("/api/auth/recovery" + suffix, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Não foi possível concluir a recuperação.");
    onSuccess();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

requestForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void submit(requestForm, "", { email: requestForm.elements.email.value }, () => {
    show(codeForm, "Se for possível recuperar essa conta, você receberá um e-mail. Cole aqui o link ou o código do e-mail.");
  });
});

codeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const code = extractCode(codeForm.elements.code.value);
  if (!/^[A-Za-z0-9_-]{8,512}$/.test(code)) {
    feedback.textContent = "Cole o link completo de recuperação ou o código do e-mail.";
    return;
  }
  void submit(codeForm, "/validate", { code }, () => {
    acceptedCode = code;
    codeForm.reset();
    show(passwordForm, "Código validado. Escolha sua nova senha.");
  });
});

passwordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { password, confirmation } = Object.fromEntries(new FormData(passwordForm));
  if (password !== confirmation) {
    feedback.textContent = "As senhas precisam ser iguais.";
    return;
  }
  void submit(passwordForm, "/confirm", { code: acceptedCode, password, confirmation }, () => {
    acceptedCode = undefined;
    passwordForm.reset();
    location.replace("/login?senha=atualizada");
  });
});

document.querySelector("#have-code").addEventListener("click", () => show(codeForm));
document.querySelector("#resend-code").addEventListener("click", () => {
  codeForm.reset();
  show(requestForm);
});
document.querySelector("#different-code").addEventListener("click", () => {
  acceptedCode = undefined;
  passwordForm.reset();
  show(codeForm);
});

const params = new URLSearchParams(location.search);
if (params.has("oobCode")) {
  history.replaceState(null, "", location.pathname);
  if (params.get("mode") === "resetPassword") {
    codeForm.elements.code.value = params.get("oobCode");
    show(codeForm);
  }
}
