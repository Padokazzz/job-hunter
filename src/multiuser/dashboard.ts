import type { FastifyInstance } from "fastify";
import type { CatalogApplication, CatalogJob, Prisma } from "@prisma/client";
import { prisma } from "../shared/db.js";
import type { ProgramathorIndexedLink } from "../sources/programathor.js";
import { normalize } from "../jobs/normalize.js";
import { detectPostingLanguage } from "../jobs/posting-language.js";
import { analyzeTechnologyGaps } from "../jobs/technology-gaps.js";
import { generateApplicationForResume } from "../applications/generate.js";
import { catalogRecentSince } from "./catalog.js";
import { configuredCatalogSources } from "./catalog-sources.js";
import { catalogScorer } from "./match.js";
import { activeProfile } from "./resumes.js";
import { encryptResumes, seal, unseal } from "./resume-encryption.js";

const stages = ["APPLICATION_READY", "APPLIED", "INTERVIEW", "OFFER", "REJECTED", "CLOSED"];
const validId = (id: string) => /^[\w-]{1,64}$/.test(id);
const activeWindow = (now: Date): Prisma.CatalogJobWhereInput => ({
  lastSeenAt: { gte: catalogRecentSince(now) }, closedAt: null,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});
const expired = (job: { expiresAt: Date | null; closedAt: Date | null }) =>
  Boolean(job.closedAt || (job.expiresAt && job.expiresAt.getTime() <= Date.now()));

function visibleApplications(): Prisma.CatalogApplicationWhereInput {
  return { OR: [{ appliedAt: { not: null } }, {
    prepared: true, job: { closedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
  }] };
}

type ApplicationData = {
  notes?: string;
  nextAction?: string;
  channel?: string;
  applicationUrl?: string;
  coverLetter?: string;
  resumeVersion?: string;
  draftNotes?: string;
};

function readPrivate(row: CatalogApplication | null | undefined): ApplicationData {
  if (!row?.privateData) return {};
  const value = row.privateData.startsWith("v1:")
    ? unseal(Buffer.from(row.privateData.slice(3), "base64"), `${row.accountId}:job:${row.jobId}`).toString()
    : row.privateData;
  return JSON.parse(value) as ApplicationData;
}

function writePrivate(accountId: string, jobId: string, data: ApplicationData) {
  const value = JSON.stringify(data);
  return encryptResumes ? `v1:${seal(Buffer.from(value), `${accountId}:job:${jobId}`).toString("base64")}` : value;
}

function normalized(job: CatalogJob) {
  const data = job.metadata as (Pick<ReturnType<typeof normalize>, "workModel" | "seniority" | "english" |
    "technologies" | "salaryMin" | "salaryMax" | "currency"> & { publishedAt?: string }) | null;
  if (data) return { ...job, ...data, externalId: job.sourcePostingId ?? job.id,
    employmentType: null, publishedAt: data.publishedAt ? new Date(data.publishedAt) : null };
  return { ...job, ...normalize({ ...job, sourcePostingId: job.sourcePostingId ?? undefined, externalId: job.sourcePostingId ?? job.id }) };
}

function classify(score: number) {
  return score >= 85 ? "PRIORITARY" : score >= 70 ? "GOOD" : score >= 55 ? "SECONDARY" : score >= 40 ? "LOW" : "DISCARD";
}

function toJob(job: CatalogJob, match: ReturnType<ReturnType<typeof catalogScorer>>, state?: CatalogApplication) {
  const { workModel, seniority, english, technologies, publishedAt, salaryMax, salaryMin, currency } = normalized(job);
  const { score, terms } = match;
  return {
    id: job.id, title: job.title, company: job.company, location: job.location, url: job.url,
    firstSeenAt: job.firstSeenAt, expiresAt: job.expiresAt, workModel, seniority, english,
    technologies, publishedAt, salaryMax, salaryMin, currency,
    sourceId: job.source, score, terms, classification: classify(score),
    status: state?.status ?? "NEW", favorited: state?.favorited ?? false, viewed: state?.viewed ?? false,
    unavailable: expired(job) || Boolean(state?.hidden), expired: expired(job),
    submittedAt: state?.appliedAt ?? null, submittedApplicationId: state?.appliedAt ? job.id : null,
    postingLanguage: detectPostingLanguage(job.title, job.description),
  };
}

const applicants = (accountId: string) => ({ applications: { where: { accountId }, take: 1 } });
type JobQuery = Record<string, string>;
const queryLimits: Record<string, number> = { search: 160, stack: 160, location: 120, company: 300 };
function queryFor(req: { query: unknown }) {
  const fields = Object.entries((req.query ?? {}) as Record<string, unknown>);
  if (fields.length > 25 || fields.some(([name, value]) =>
    typeof value !== "string" || value.length > (Object.hasOwn(queryLimits, name) ? queryLimits[name]! : 128))) {
    throw Object.assign(new Error("Filtros inválidos."), { statusCode: 400, code: "INVALID_FILTERS" });
  }
  const query = Object.fromEntries(fields) as JobQuery;
  if (query.scoreMin && (!/^\d{1,3}$/.test(query.scoreMin) || Number(query.scoreMin) > 100)) {
    throw Object.assign(new Error("Pontuação fora do intervalo."), { statusCode: 400, code: "INVALID_FILTERS" });
  }
  return query;
}
const textTerms = (value?: string) => typeof value === "string" ? value.toLowerCase().trim().split(/\s+/).slice(0, 12) : [];
const countBy = (items: string[]) => Object.fromEntries([...items.reduce((map, key) =>
  map.set(key, (map.get(key) ?? 0) + 1), new Map<string, number>())]);
const offsetOf = (value?: string) => Math.max(0, Math.min(100_000, Math.trunc(Number(value)) || 0));
const includes = (value: string, part?: string) => !part || value.toLowerCase().includes(part.toLowerCase());

type CatalogRow = CatalogJob & { applications: CatalogApplication[] };
type CatalogView = { jobs: ReturnType<typeof toJob>[]; rows: CatalogRow[]; resume: Awaited<ReturnType<typeof activeProfile>> };
const pendingRankings = new Map<string, Promise<CatalogView>>();

async function catalogView(accountId: string) {
  const pending = pendingRankings.get(accountId);
  if (pending) return pending;
  if (pendingRankings.size >= 6) throw Object.assign(new Error("Busca ocupada."), { statusCode: 429 });
  const compute = (async () => {
    const [resume, rows] = await Promise.all([
      activeProfile(accountId),
      prisma.catalogJob.findMany({
        where: activeWindow(new Date()), include: applicants(accountId),
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }], take: 1500,
      }),
    ]);
    const score = catalogScorer(resume?.textContent ?? "");
    return { jobs: rows.map((row) => toJob(row, score(row), row.applications[0])), rows, resume };
  })();
  pendingRankings.set(accountId, compute);
  try { return await compute; }
  finally { pendingRankings.delete(accountId); }
}

const language = (q: JobQuery, job: ReturnType<typeof toJob>) =>
  job.postingLanguage !== "en" || q.includeEnglish === "true";

function filterJobs(jobs: ReturnType<typeof toJob>[], q: JobQuery) {
  return jobs.filter((job) =>
    language(q, job) && job.unavailable === (q.availability === "unavailable") &&
    (q.application === "submitted" ? Boolean(job.submittedAt)
      : q.application === "all" || q.availability === "unavailable" || ["APPLIED", "INTERVIEW", "OFFER"].includes(q.status ?? "") || !job.submittedAt) &&
    (!q.scoreMin || job.score >= Number(q.scoreMin)) &&
    (!q.source || job.sourceId === q.source) && (!q.status || job.status === q.status) &&
    (!q.seniority || job.seniority === q.seniority) && (!q.workModel || job.workModel === q.workModel) &&
    (!q.english || job.english === q.english) && (q.favorited !== "true" || job.favorited) &&
    (q.viewed !== "false" || !job.viewed) && includes(job.location, q.location) && includes(job.company, q.company) &&
    (!q.fromDate || job.firstSeenAt >= new Date(q.fromDate)) &&
    textTerms(q.search).every((term) => includes(`${job.title} ${job.company} ${job.technologies.join(" ")}`, term)) &&
    (!q.stack || q.stack.split(",").some((term) => includes(job.technologies.join(" "), term.trim()))));
}

function dateInput(value?: string, offset?: string, next = false) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return undefined;
  if (next) date.setUTCDate(date.getUTCDate() + 1);
  const minutes = Number(offset);
  if (Number.isInteger(minutes) && Math.abs(minutes) <= 840) date.setUTCMinutes(minutes);
  return date;
}

function validLink(value: string) {
  if (value.length > 2048 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
}

async function lockedState(tx: Prisma.TransactionClient, accountId: string, jobId: string) {
  await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${accountId} FOR UPDATE`;
  return tx.catalogApplication.findUnique({ where: { accountId_jobId: { accountId, jobId } } });
}

export function dashboardRoutes(app: FastifyInstance) {
  app.get("/stats", async (req) => {
    const { jobs } = await catalogView(req.accountId);
    const visible = jobs.filter((job) => !job.unavailable && language(queryFor(req), job));
    const companies = countBy(visible.map((job) => job.company));
    return {
      total: visible.length, favorited: visible.filter((job) => job.favorited).length,
      applied: await prisma.catalogApplication.count({ where: { accountId: req.accountId, appliedAt: { not: null } } }),
      byClassification: countBy(visible.map((job) => job.classification)),
      bySource: countBy(visible.map((job) => job.sourceId)), byStatus: countBy(visible.map((job) => job.status)),
      topCompanies: Object.entries(companies).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([company, count]) => ({ company, count })),
      dbMode: "PostgreSQL",
    };
  });

  app.get("/companies", async (req) => {
    const { jobs } = await catalogView(req.accountId);
    return Object.entries(countBy(jobs.filter((job) => !job.unavailable && language(queryFor(req), job)).map((job) => job.company)))
      .sort((a, b) => b[1] - a[1]).slice(0, 150).map(([company, count]) => ({ company, count }));
  });

  app.get("/jobs/recent", async (req) => {
    const { jobs } = await catalogView(req.accountId);
    return filterJobs(jobs, queryFor(req)).filter((job) => job.score > 0)
      .sort((a, b) => b.score - a.score || +b.firstSeenAt - +a.firstSeenAt).slice(0, 10);
  });

  app.get("/jobs", async (req) => {
    const q = queryFor(req);
    const { jobs } = await catalogView(req.accountId);
    const items = filterJobs(jobs, q);
    const columns = {
      title: "title", company: "company", source: "sourceId", score: "score",
      classification: "classification", status: "status", workModel: "workModel",
      seniority: "seniority", favorited: "favorited", firstSeenAt: "firstSeenAt", publishedAt: "publishedAt",
    } as const;
    const sort = Object.hasOwn(columns, q.sort ?? "") ? columns[q.sort as keyof typeof columns] : "score";
    const order = q.order === "asc" ? 1 : -1;
    items.sort((a, b) => {
      const left = a[sort];
      const right = b[sort];
      if (left == null || right == null) return Number(left == null) - Number(right == null);
      const cmp = typeof left === "string" && typeof right === "string" ? left.localeCompare(right) : Number(left) - Number(right);
      return order * cmp || a.id.localeCompare(b.id);
    });
    const offset = offsetOf(q.offset);
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(q.limit)) || 50));
    return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
  });

  app.get<{ Params: { id: string } }>("/jobs/:id", async (req, reply) => {
    const job = validId(req.params.id) && await prisma.catalogJob.findUnique({
      where: { id: req.params.id }, include: applicants(req.accountId),
    });
    const state = job ? job.applications[0] : undefined;
    if (!job || (expired(job) && !state?.appliedAt)) return reply.code(404).send({ error: "Vaga não encontrada." });
    const resume = await activeProfile(req.accountId);
    const match = catalogScorer(resume?.textContent ?? "")(job);
    const details = readPrivate(state);
    return {
      ...toJob(job, match, state), description: job.description, notes: details.notes,
      matchReasons: match.terms.map((term) => `Termo em comum: ${term}`),
      concerns: job.expiresAt && +job.expiresAt <= Date.now() ? ["Prazo de inscrição expirado"]
        : job.closedAt ? ["Vaga encerrada pela fonte"] : [],
      breakdown: resume ? [{ category: "Afinidade textual", points: match.score, maxPoints: 100 }] : [],
      applications: state && (state.prepared || state.appliedAt) ? [{
        id: job.id, status: state.status, appliedAt: state.appliedAt, coverLetter: details.coverLetter,
        resumeVersion: details.resumeVersion, notes: details.draftNotes, applicationUrl: details.applicationUrl,
      }] : [],
    };
  });

  app.post<{ Params: { id: string } }>("/jobs/:id/action", { bodyLimit: 24 * 1024 }, async (req, reply) => {
    const jobId = req.params.id;
    const accountId = req.accountId;
    const { action, value } = (req.body ?? {}) as { action?: string; value?: unknown };
    if (!validId(jobId) || !action || !["prepare", "applied", "favorite", "view", "approve", "ignore", "notes", "unavailable"].includes(action)) {
      return reply.code(400).send({ error: "Ação inválida." });
    }
    const job = await prisma.catalogJob.findUnique({ where: { id: jobId }, include: applicants(accountId) });
    if (!job || (expired(job) && !job.applications[0]?.appliedAt)) return reply.code(404).send({ error: "Vaga não encontrada." });
    const draft = action === "prepare" ? await activeProfile(accountId) : null;
    if (action === "prepare" && !draft) return reply.code(422).send({ error: "Envie um currículo para preparar uma candidatura." });
    const generated = draft ? generateApplicationForResume(normalized(job), draft, req.accountEmail) : null;

    const submission = value && typeof value === "object"
      ? value as { appliedAt?: string; channel?: string; confirmationUrl?: string } : {};
    const appliedAt = typeof submission.appliedAt === "string" && submission.appliedAt ? new Date(submission.appliedAt) : new Date();
    if (action === "applied" && (
      [submission.appliedAt, submission.channel, submission.confirmationUrl].some((x) => x !== undefined && typeof x !== "string") ||
      !Number.isFinite(+appliedAt) || +appliedAt > Date.now() + 86_400_000 || (submission.channel?.length ?? 0) > 80 ||
      (submission.confirmationUrl && !validLink(submission.confirmationUrl.trim()))
    )) return reply.code(400).send({ error: "Confira a data, o canal e o link de confirmação." });
    if (action === "notes" && (typeof value !== "string" || value.length > 3000 || value.includes("\0"))) {
      return reply.code(400).send({ error: "As anotações devem ter até 3000 caracteres." });
    }
    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "CatalogJob" WHERE id = ${jobId} FOR KEY SHARE`;
      if (!locked.length) return null;
      const row = await lockedState(tx, accountId, jobId);
      const detail = readPrivate(row);
      const update: Prisma.CatalogApplicationUncheckedUpdateInput = {};
      let status = row?.status ?? "NEW";
      if (action === "favorite") update.favorited = value !== false;
      if (action === "view") { update.viewed = true; if (status === "NEW") status = "REVIEWING"; }
      if (action === "approve" && !row?.appliedAt) status = "APPROVED";
      if (action === "ignore" && !row?.appliedAt) status = "REJECTED";
      if (action === "unavailable") update.hidden = value === true;
      if (action === "notes") update.privateData = writePrivate(accountId, jobId, { ...detail, notes: String(value) });
      if (action === "prepare" && generated) {
        const { coverLetter, resumeVersion, message, highlights, answers } = generated;
        if (!row?.appliedAt) status = "APPLICATION_READY";
        update.prepared = true;
        update.privateData = writePrivate(accountId, jobId, {
          ...detail, coverLetter, resumeVersion, draftNotes: JSON.stringify({ message, highlights, answers }),
        });
      }
      if (action === "applied" && !row?.appliedAt) {
        status = "APPLIED";
        update.appliedAt = appliedAt;
        update.privateData = writePrivate(accountId, jobId, {
          ...detail, channel: submission.channel?.trim(), applicationUrl: submission.confirmationUrl?.trim(),
        });
      }
      update.status = status;
      const saved = await tx.catalogApplication.upsert({
        where: { accountId_jobId: { accountId, jobId } },
        create: { accountId, jobId, appliedAt: null, ...update } as Prisma.CatalogApplicationUncheckedCreateInput, update,
      });
      return { ok: true, status, favorited: saved.favorited, unavailable: saved.hidden,
        applicationId: jobId, alreadySubmitted: Boolean(row?.appliedAt) };
    }, { timeout: 15_000 });
    return result ?? reply.code(404).send({ error: "Vaga não encontrada." });
  });

  app.get("/applications", async (req, reply) => {
    const q = queryFor(req);
    const from = dateInput(q.since, q.sinceOffset);
    const to = dateInput(q.until, q.untilOffset, true);
    if ((q.since && !from) || (q.until && !to) || (from && to && from >= to)) {
      return reply.code(400).send({ error: "Informe um período válido." });
    }
    const where: Prisma.CatalogApplicationWhereInput = {
      accountId: req.accountId, ...visibleApplications(), jobId: q.id || undefined,
      status: q.stage || undefined,
      appliedAt: q.submitted === "true" ? { not: null, gte: from, lt: to } : from || to ? { gte: from, lt: to } : undefined,
      job: { AND: textTerms(q.search).map((term) => ({ OR: [
        { title: { contains: term, mode: "insensitive" } }, { company: { contains: term, mode: "insensitive" } },
      ] })) },
    };
    const limit = 25;
    const offset = offsetOf(q.offset);
    const [total, rows] = await Promise.all([
      prisma.catalogApplication.count({ where }),
      prisma.catalogApplication.findMany({
        where, skip: offset, take: limit,
        orderBy: q.sort === "followUp" ? [{ followUpOn: { sort: "asc", nulls: "last" } }, { jobId: "asc" }]
          : [{ appliedAt: { sort: "desc", nulls: "last" } }, { jobId: "asc" }],
        include: { job: { select: { title: true, company: true, url: true, expiresAt: true, closedAt: true } } },
      }),
    ]);
    return { total, offset, limit, items: rows.map((row) => {
      const { applicationUrl, channel, nextAction } = readPrivate(row);
      return {
        id: row.jobId, jobId: row.jobId, jobTitle: row.job.title, company: row.job.company, jobUrl: row.job.url,
        status: row.status, appliedAt: row.appliedAt, followUpOn: row.followUpOn, applicationUrl, channel, nextAction,
        unavailable: row.hidden || expired(row.job), expired: expired(row.job),
      };
    }) };
  });

  app.patch<{ Params: { id: string } }>("/applications/:id/follow-up", async (req, reply) => {
    const { id } = req.params;
    const { nextAction, followUpOn } = (req.body ?? {}) as { nextAction?: string; followUpOn?: string };
    if (typeof nextAction !== "string" || nextAction.trim().length > 200 || nextAction.includes("\0") || typeof followUpOn !== "string" ||
        (followUpOn && !dateInput(followUpOn))) {
      return reply.code(400).send({ error: "Informe uma ação de até 200 caracteres e uma data válida." });
    }
    const updated = await prisma.$transaction(async (tx) => {
      const row = await lockedState(tx, req.accountId, id);
      if (!row?.appliedAt && !row?.prepared) return false;
      await tx.catalogApplication.update({
        where: { accountId_jobId: { accountId: req.accountId, jobId: id } },
        data: { followUpOn: followUpOn || null, privateData: writePrivate(req.accountId, id, { ...readPrivate(row), nextAction: nextAction.trim() }) },
      });
      return true;
    });
    if (!updated) return reply.code(404).send({ error: "Candidatura não encontrada." });
    return { ok: true };
  });

  app.patch<{ Params: { id: string } }>("/applications/:id/stage", async (req, reply) => {
    const { stage } = (req.body ?? {}) as { stage?: string };
    if (!stage || !stages.includes(stage)) return reply.code(400).send({ error: "Etapa inválida." });
    const changed = await prisma.$transaction(async (tx) => {
      const row = await lockedState(tx, req.accountId, req.params.id);
      if (!row?.prepared && !row?.appliedAt) return false;
      await tx.catalogApplication.update({
        where: { accountId_jobId: { accountId: req.accountId, jobId: req.params.id } },
        data: { status: stage, appliedAt: stage === "APPLIED" ? row.appliedAt ?? new Date() : row.appliedAt },
      });
      return true;
    });
    if (!changed) return reply.code(404).send({ error: "Candidatura não encontrada." });
    return { ok: true };
  });

  app.get("/technology-gaps", async (req, reply) => {
    const q = queryFor(req);
    const minScore = Number(q.minScore ?? 55);
    const days = Number(q.days ?? 90);
    if (![55, 70, 85].includes(minScore) || ![0, 30, 90].includes(days)) {
      return reply.code(400).send({ error: "Selecione um período e uma aderência mínima válidos." });
    }
    const { jobs, rows, resume } = await catalogView(req.accountId);
    if (!resume) return { resumeName: null, resumeTechnologyCount: 0, jobCount: 0, gaps: [] };
    const descriptions = new Map(rows.map((job) => [job.id, job.description]));
    const selected = jobs.filter((job) => !job.unavailable && language(q, job) && job.score >= minScore &&
      (!days || +job.firstSeenAt >= Date.now() - days * 86_400_000));
    return { resumeName: resume.originalName, ...analyzeTechnologyGaps(resume.textContent, selected.map((job) => ({
      ...job, description: descriptions.get(job.id) ?? "",
    }))) };
  });

  app.get("/sources", async () => {
    const [runs, indexedRun] = await Promise.all([
      prisma.catalogRun.findMany({ take: 20, orderBy: { finishedAt: "desc" } }),
      prisma.catalogRun.findFirst({
        where: {
          finishedAt: { gte: catalogRecentSince(new Date()) },
          sources: { array_contains: [{ id: "programathor", status: "INDEXED" }] },
        },
        orderBy: { finishedAt: "desc" },
      }),
    ]);
    return configuredCatalogSources().map(({ id, name, enabled, note }) => {
      const source = { id, name, enabled, note };
      const run = runs.find((item) => sourceResults(item.sources).some(({ id, status }) => id === source.id && status !== "PENDING"));
      const results = run ? sourceResults(run.sources).filter(({ id }) => id === source.id) : [];
      const failed = results.filter(({ status }) => status === "ERROR").length;
      const indexedLinks = id === "programathor" && indexedRun && !results.some((result) => result.status === "OK")
        ? sourceResults(indexedRun.sources).find((item) => item.id === id)?.indexedLinks : undefined;
      const status = !enabled ? "INACTIVE" : !results.length ? "IDLE"
        : indexedLinks?.length ? "INDEXED"
          : !failed ? "OK" : failed < results.length ? "PARTIAL" : "ERROR";
      return { ...source, status, indexedLinks, indexedAt: indexedLinks ? indexedRun?.finishedAt : undefined,
        lastRunAt: run?.finishedAt, lastRun: { status,
        jobsFound: results.reduce((sum, r) => sum + r.jobsFound, 0), error: results.find((result) => result.error)?.error ?? (failed ? "Uma ou mais consultas falharam." : null) } };
    });
  });

  app.get("/reports", async (req) => {
    const [reports, { jobs }] = await Promise.all([dailyReports(), catalogView(req.accountId)]);
    return reports.map((report) => ({ ...report, totalRelevant: reportJobs(jobs, report.id, queryFor(req)).length }));
  });

  app.get<{ Params: { id: string } }>("/reports/:id", async (req, reply) => {
    const [reports, { jobs }] = await Promise.all([dailyReports(), catalogView(req.accountId)]);
    const report = reports.find(({ id }) => id === req.params.id);
    if (!report) return reply.code(404).send({ error: "Relatório não encontrado." });
    const relevant = reportJobs(jobs, report.id, queryFor(req));
    return { ...report, totalRelevant: relevant.length, byClassification: countBy(relevant.map((job) => job.classification)),
      topJobs: relevant.sort((a, b) => b.score - a.score).slice(0, 10) };
  });
}

function sourceResults(value: Prisma.JsonValue) {
  return (Array.isArray(value) ? value : []) as { id: string; status: string; jobsFound: number; error?: string; indexedLinks?: ProgramathorIndexedLink[] }[];
}

async function dailyReports() {
  const grouped = new Map<string, number>();
  for (const row of await prisma.catalogRun.findMany({ orderBy: { finishedAt: "desc" }, take: 2500 })) {
    const day = row.finishedAt.toISOString().slice(0, 10);
    const found = sourceResults(row.sources).reduce((sum, item) => sum + item.jobsFound, 0);
    grouped.set(day, (grouped.get(day) ?? 0) + found);
  }
  return [...grouped.entries()].map(([id, totalFound]) => ({ id, date: id, totalFound }));
}

function reportJobs(jobs: ReturnType<typeof toJob>[], day: string, query: JobQuery) {
  return jobs.filter((job) => language(query, job) && !job.unavailable && job.score >= 55 &&
    job.firstSeenAt.toISOString().startsWith(day));
}
