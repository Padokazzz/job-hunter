const byId = (id) => document.getElementById(id);

async function api(path, options) {
  const response = await fetch(`/api${path}`, options);
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) showAccount(null);
    throw new Error(`${data.error || "Não foi possível concluir a operação."}${data.code ? ` (${data.code})` : ""}`);
  }
  return data;
}

let generation = 0;
let collectionView = 0;
let monitoringCollection = false;
let appliedPage = 1;
let appliedGeneration = 0;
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
  appliedPage = 1;
  appliedGeneration++;
  byId("applied-jobs").replaceChildren();
  byId("applied-status").textContent = "";
  byId("applied-pages").hidden = true;
  byId("resume-name").textContent = "";
  byId("resume-actions").hidden = true;
  byId("catalog-status").textContent = "";
}

async function refresh() {
  const version = ++generation;
  const [{ resume }] = await Promise.all([api("/resume"), refreshApplications()]);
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
    const li = jobItem(job);
    const terms = document.createElement("p");
    terms.className = "muted";
    terms.textContent = `Termos em comum · ${job.terms.join(", ")}`;
    li.append(terms, applicationButton(job.id, false));
    byId("jobs").append(li);
  }
}

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

function jobItem(job) {
  const li = document.createElement("li");
  const url = new URL(job.url);
  if (url.protocol === "https:") {
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = job.title;
    li.append(link);
  } else {
    li.textContent = job.title;
  }
  const source = { gupy: "Gupy", jobicy: "Jobicy" }[job.source] ?? job.source;
  const meta = document.createElement("p");
  const deadline = job.expiresAt && new Date(job.expiresAt);
  const availability = deadline && deadline <= new Date() ? "Prazo expirado"
    : job.closedAt ? "Vaga encerrada"
    : deadline ? `Inscrições até ${dateFormat.format(deadline)}` : "";
  meta.textContent = [job.company, job.location, source, job.score && `Afinidade ${job.score}/100`, availability].filter(Boolean).join(" · ");
  li.append(meta);
  return li;
}

async function refreshApplications(page = appliedPage) {
  const version = ++appliedGeneration;
  const { applications, hasMore } = await api(`/applications?page=${page}`);
  if (version !== appliedGeneration) return;
  if (page > 1 && !applications.length) {
    await refreshApplications(page - 1);
    return;
  }
  appliedPage = page;
  byId("applied-status").textContent = applications.length ? "" : "Nenhuma candidatura registrada.";
  byId("applied-prev").disabled = page <= 1;
  byId("applied-next").disabled = !hasMore;
  byId("applied-pages").hidden = page <= 1 && !hasMore;
  byId("applied-jobs").replaceChildren(...applications.map(({ job, appliedAt }) => {
    const li = jobItem(job);
    const date = document.createElement("p");
    date.textContent = `Candidatura registrada em ${dateFormat.format(new Date(appliedAt))}`;
    li.append(date, applicationButton(job.id, true));
    return li;
  }));
}

function applicationButton(id, applied) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = applied ? "Remover do histórico" : "Marcar como aplicada";
  button.addEventListener("click", () => {
    const view = collectionView;
    void perform(async () => {
      await api(`/applications/${encodeURIComponent(id)}`, { method: applied ? "DELETE" : "PUT" });
      if (view !== collectionView) return;
      if (!applied) appliedPage = 1;
      await refresh();
    }, [button]);
  });
  return button;
}

byId("applied-prev").addEventListener("click", () => void perform(() => refreshApplications(appliedPage - 1)));
byId("applied-next").addEventListener("click", () => void perform(() => refreshApplications(appliedPage + 1)));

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
  const action = event.submitter?.value ?? "login";
  void perform(async () => {
    const { email, confirmationRequired } = await api(`/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (confirmationRequired) {
      form.elements.password.value = "";
      byId("feedback").textContent = "Confira a caixa de entrada e o spam. Abra o link de confirmação do Firebase e depois volte para entrar.";
      return;
    }
    form.reset();
    showAccount(email);
    await refresh();
  }, [...form.querySelectorAll("button")]);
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
  byId("resend").hidden = !emailConfirmation;
  const response = await fetch("/api/me");
  if (response.status === 401) return;
  if (!response.ok) throw new Error("Não foi possível verificar a sessão.");
  const { email } = await response.json();
  showAccount(email);
  await refresh();
});
