const byId = (id) => document.getElementById(id);

async function api(path, options) {
  const response = await fetch(`/api${path}`, options);
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) showAccount(null);
    throw new Error(data.error || "Não foi possível concluir a operação.");
  }
  return data;
}

let generation = 0;
let collectionView = 0;
let monitoringCollection = false;
function showAccount(email) {
  generation++;
  collectionView++;
  monitoringCollection = false;
  byId("collect").disabled = false;
  byId("collection-status").textContent = "";
  byId("auth").hidden = Boolean(email);
  byId("workspace").hidden = !email;
  byId("logout").hidden = !email;
  byId("account").textContent = email || "";
  byId("jobs").replaceChildren();
  byId("resume-name").textContent = "";
  byId("resume-actions").hidden = true;
  byId("catalog-status").textContent = "";
}

async function refresh() {
  const version = ++generation;
  const { resume } = await api("/resume");
  if (version !== generation) return;
  byId("resume-name").textContent = resume ? resume.name : "Nenhum currículo salvo.";
  byId("resume-actions").hidden = !resume;
  byId("jobs").replaceChildren();
  byId("catalog-status").textContent = resume ? "Buscando vagas…" : "Envie seu currículo para ver recomendações.";
  if (!resume) return;
  const { jobs, catalogSize } = await api("/jobs");
  if (version !== generation) return;
  byId("catalog-status").textContent = jobs.length ? "Ordenadas por afinidade de termos com o seu currículo."
    : catalogSize ? "Nenhuma vaga compatível encontrada no catálogo atual." : "O catálogo ainda está sem vagas recentes.";
  for (const job of jobs) {
    const url = new URL(job.url);
    if (url.protocol !== "https:") continue;
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = job.title;
    const meta = document.createElement("p");
    const source = { gupy: "Gupy", jobicy: "Jobicy" }[job.source] ?? job.source;
    meta.textContent = [job.company, job.location, source, `Afinidade ${job.score}/100`].filter(Boolean).join(" · ");
    const terms = document.createElement("p");
    terms.className = "muted";
    terms.textContent = `Termos em comum · ${job.terms.join(", ")}`;
    li.append(link, meta, terms);
    byId("jobs").append(li);
  }
}

async function monitorCollection(initialState, view) {
  if (view !== collectionView || monitoringCollection) return;
  monitoringCollection = true;
  const button = byId("collect");
  const status = byId("collection-status");
  button.disabled = true;
  try {
    let state = initialState;
    const wasRunning = state.status === "RUNNING";
    const deadline = Date.now() + 4.5 * 60_000;
    while (state.status === "RUNNING" && Date.now() < deadline) {
      status.textContent = "Coletando vagas nas fontes…";
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (view !== collectionView) return;
      state = await api("/jobs/collection");
      if (view !== collectionView) return;
    }
    if (state.status === "RUNNING") {
      status.textContent = "A coleta continua. Você pode consultar o andamento pelo botão.";
      return;
    }
    if (state.status === "FAILED") {
      status.textContent = "A coleta falhou. As vagas já salvas continuam disponíveis.";
    } else if (state.status === "PARTIAL") {
      status.textContent = "Catálogo atualizado. Algumas fontes ficaram indisponíveis.";
    } else if (state.status === "SUCCESS") {
      status.textContent = wasRunning ? "Coleta concluída." : "O catálogo já foi atualizado recentemente.";
    }
    if (wasRunning) await refresh();
  } catch (error) {
    if (view === collectionView) status.textContent = error.message;
  } finally {
    if (view === collectionView) {
      monitoringCollection = false;
      button.disabled = false;
    }
  }
}

byId("collect").addEventListener("click", async () => {
  if (monitoringCollection) return;
  const view = collectionView;
  const button = byId("collect");
  const status = byId("collection-status");
  button.disabled = true;
  status.textContent = "Solicitando coleta…";
  try {
    const state = await api("/jobs/collection", { method: "POST" });
    await monitorCollection(state, view);
  } catch (error) {
    if (view === collectionView) status.textContent = error.message;
  } finally {
    if (view === collectionView) button.disabled = monitoringCollection;
  }
});

async function perform(action, buttons = []) {
  byId("feedback").textContent = "";
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    byId("feedback").textContent = error.message;
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

byId("credentials").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form));
  const action = event.submitter?.value === "register" ? "register" : "login";
  void perform(async () => {
    const { email, confirmationRequired } = await api(`/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    form.reset();
    if (confirmationRequired) { openConfirmation(email); return; }
    showAccount(email);
    await refresh();
  }, [...form.querySelectorAll("button")]);
});

const confirmation = byId("confirmation");

function openConfirmation(email) {
  byId("credentials").hidden = true;
  byId("open-confirmation").hidden = true;
  confirmation.hidden = false;
  confirmation.elements.email.value = email;
  (email ? confirmation.elements.code : confirmation.elements.email).focus();
}

byId("open-confirmation").addEventListener("click", () => openConfirmation(byId("credentials").elements.email.value));
byId("back-to-login").addEventListener("click", () => {
  confirmation.hidden = true;
  confirmation.reset();
  byId("credentials").hidden = false;
  byId("open-confirmation").hidden = false;
  byId("feedback").textContent = "";
});

confirmation.addEventListener("submit", (event) => {
  event.preventDefault();
  const action = event.submitter?.value === "resend" ? "resend" : "verify";
  if (!confirmation.elements.email.reportValidity()) return;
  const body = Object.fromEntries(new FormData(confirmation));
  void perform(async () => {
    const { email } = await api(`/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (action === "resend") {
      byId("feedback").textContent = "Confira sua caixa de entrada para receber um novo código.";
      return;
    }
    confirmation.reset();
    confirmation.hidden = true;
    byId("credentials").hidden = false;
    byId("open-confirmation").hidden = false;
    showAccount(email);
    await refresh();
  }, [...confirmation.querySelectorAll("button")]);
});

byId("upload").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = new FormData(form);
  void perform(async () => {
    const view = collectionView;
    const { collection } = await api("/resume", { method: "PUT", body });
    form.reset();
    if (view !== collectionView) return;
    void monitorCollection(collection, view);
    await refresh();
  }, [form.querySelector("button"), byId("remove"), byId("logout")]);
});

byId("remove").addEventListener("click", () => {
  if (!window.confirm("Remover o currículo da sua conta?")) return;
  void perform(async () => {
    await api("/resume", { method: "DELETE" });
    await refresh();
  }, [byId("remove"), byId("logout"), byId("upload").querySelector("button")]);
});

byId("logout").addEventListener("click", () => {
  void perform(async () => {
    await api("/auth/logout", { method: "POST" });
    showAccount(null);
  }, [byId("logout")]);
});

void perform(async () => {
  showAccount(null);
  const { emailConfirmation } = await api("/auth/config");
  byId("open-confirmation").hidden = !emailConfirmation;
  const response = await fetch("/api/me");
  if (response.status === 401) return;
  if (!response.ok) throw new Error("Não foi possível verificar a sessão.");
  const { email } = await response.json();
  showAccount(email);
  await refresh();
});
