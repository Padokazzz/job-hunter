import "../shared/env.js";
import { createHash } from "node:crypto";
import { prisma } from "../shared/db.js";
import { CatalogSourceError } from "../sources/types.js";
import { fetchJobicyStatuses } from "../sources/jobicy.js";
import { ProgramathorAccessError, searchProgramathorIndex, type ProgramathorIndexedLink } from "../sources/programathor.js";
import { IndeedPendingError } from "../sources/indeed-scraper.js";
import { configuredCatalogSources } from "./catalog-sources.js";
import { normalize, type RawJob } from "../jobs/normalize.js";

async function saveCatalog(jobs: RawJob[], lastSeenAt: Date) {
  const records = new Map<string, import("@prisma/client").Prisma.CatalogJobCreateManyInput>();
  for (const job of jobs) {
    if (typeof job.title !== "string" || typeof job.description !== "string" || typeof job.company !== "string") continue;
    const url = URL.canParse(job.url) ? new URL(job.url) : null;
    if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) continue;
    url.hash = "";
    const id = createHash("sha256").update(`${job.source}:${job.externalId}`).digest("hex");
    const normalized = normalize(job);
    const { workModel, seniority, english, technologies, salaryMin, salaryMax, currency } = normalized;
    records.set(id, {
      id, source: job.source, url: url.href, lastSeenAt,
      sourcePostingId: job.sourcePostingId, expiresAt: job.expiresAt,
      metadata: { workModel, seniority, english, technologies, salaryMin, salaryMax, currency,
        publishedAt: normalized.publishedAt && Number.isFinite(normalized.publishedAt.getTime()) ? normalized.publishedAt.toISOString() : null },
      title: job.title.slice(0, 300).replace(/\0/g, ""),
      company: job.company.slice(0, 300).replace(/\0/g, ""),
      location: typeof job.location === "string" ? job.location.slice(0, 300).replace(/\0/g, "") : "",
      description: job.description.slice(0, 8000).replace(/\0/g, ""),
    });
  }
  const rows = [...records.values()];
  for (let i = 0; i < rows.length; i += 50) {
    await prisma.$transaction(rows.slice(i, i + 50).map((row) => prisma.catalogJob.upsert({
      where: { id: row.id }, create: row, update: row,
    })));
  }
  return rows.length;
}

export const catalogRecentSince = (now: Date) => new Date(now.getTime() - 7 * 86400_000);

async function syncJobicyStatus(signal: AbortSignal, now: Date) {
  const pending = await prisma.catalogJob.findMany({
    where: {
      source: "jobicy", sourcePostingId: { not: null },
      AND: [
        { OR: [{ lastSeenAt: { gte: catalogRecentSince(now) } }, { closedAt: null, applications: { some: {} } }] },
        { OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: new Date(now.getTime() - 60 * 60_000) } }] },
      ],
    },
    orderBy: [{ statusCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    select: { id: true, sourcePostingId: true, closedAt: true },
    take: 500,
  });
  for (let i = 0; i < pending.length; i += 100) {
    const batch = pending.slice(i, i + 100);
    const ids = batch.flatMap((job) => job.sourcePostingId ? [job.sourcePostingId] : []);
    const statuses = await fetchJobicyStatuses(ids, signal);
    await prisma.$transaction(batch.map((job) => {
      const status = statuses.get(job.sourcePostingId ?? "");
      const closedAt = status === "closed" ? job.closedAt ?? now : status === "active" ? null : job.closedAt;
      return prisma.catalogJob.update({ where: { id: job.id }, data: { statusCheckedAt: now, closedAt } });
    }));
  }
}

const cooldownMs = 5 * 60_000;
const collectionLimitMs = 3 * 60_000;
const indeedSnapshotMaxAgeMs = 2 * 86400_000;
const indeedDailyLimit = 2;

async function readIndeedState(accountId: string, now: Date) {
  const row = await prisma.account.findUniqueOrThrow({
    where: { id: accountId }, select: { indeedCollection: true },
  });
  const value = row.indeedCollection;
  const state = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const day = now.toISOString().slice(0, 10);
  const successes = state.day === day && typeof state.successes === "number" ? state.successes : 0;
  const snapshotId = typeof state.snapshotId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(state.snapshotId) &&
    typeof state.submittedAt === "number" && +now - state.submittedAt < indeedSnapshotMaxAgeMs
    ? state.snapshotId : undefined;
  return { day, successes, snapshotId };
}

async function prepareIndeedCollection(accountId: string, now: Date) {
  const { day, successes, snapshotId } = await readIndeedState(accountId, now);
  if (!snapshotId && successes >= indeedDailyLimit) return null;
  const update = async (indeedCollection: import("@prisma/client").Prisma.InputJsonObject) => {
    await prisma.account.update({ where: { id: accountId }, data: { indeedCollection }, select: { id: true } });
  };
  return {
    snapshotId,
    save: (id: string) => update({ day, successes, snapshotId: id, submittedAt: +now }),
    discard: () => update({ day, successes }),
  };
}

async function finishIndeedCollection(accountId: string, jobs: RawJob[], now: Date) {
  const { day, successes } = await readIndeedState(accountId, now);
  const returnedAvailableJobs = jobs.some((job) => !job.expiresAt || job.expiresAt > now);
  await prisma.account.update({
    where: { id: accountId },
    data: { indeedCollection: { day, successes: Math.min(indeedDailyLimit, successes + Number(returnedAvailableJobs)) } },
    select: { id: true },
  });
}

const programathorIndexQuotaId = 3;

async function collectProgramathorIndex(signal: AbortSignal) {
  const token = process.env.BRIGHTDATA_API_TOKEN?.trim().replace(/^Bearer\s+/i, "");
  if (!token || /\s|:\/\//.test(token)) return null;
  const now = new Date();
  const idle = new Date(0);
  await prisma.catalogCollection.createMany({
    data: [{ id: programathorIndexQuotaId, status: "IDLE", leaseUntil: idle, retryAfter: idle }],
    skipDuplicates: true,
  });
  const claim = await prisma.catalogCollection.updateMany({
    where: { id: programathorIndexQuotaId, retryAfter: { lte: now } },
    data: { retryAfter: new Date(now.getTime() + 86400_000) },
  });
  return claim.count ? searchProgramathorIndex(token, signal) : null;
}

type SourceProgress = { id: string; status: string; jobsFound: number; error?: string; indexedLinks?: ProgramathorIndexedLink[] };
type CollectionProgress = { accountId?: string; sources: Map<string, SourceProgress> };
let activeProgress: CollectionProgress | undefined;

async function collect(progress: CollectionProgress, resumeOnly: boolean) {
  const { accountId, sources: sourceProgress } = progress;
  const signal = AbortSignal.timeout(collectionLimitMs);
  const sourceSignal = AbortSignal.any([signal, AbortSignal.timeout(110_000)]);
  const lastSeenAt = new Date();
  const sources = configuredCatalogSources().filter((source) => source.enabled &&
    (!resumeOnly || source.id === "indeed") && (source.id !== "indeed" || accountId));
  for (const { id } of sources) sourceProgress.set(id, { id, status: "RUNNING", jobsFound: 0 });

  let writes = Promise.resolve();
  await Promise.all(sources.map(async (source) => {
    const { id } = source;
    try {
      const checkpoint = id === "indeed" && accountId ? await prepareIndeedCollection(accountId, lastSeenAt) : undefined;
      if (id === "indeed" && (!checkpoint || (resumeOnly && !checkpoint.snapshotId))) {
        sourceProgress.delete(id);
        return;
      }
      const jobs = await source.collect(sourceSignal, checkpoint ?? undefined);
      const write = writes.then(async () => {
        const count = await saveCatalog(jobs, lastSeenAt);
        if (id === "indeed" && accountId) await finishIndeedCollection(accountId, jobs, new Date());
        console.log(`[catálogo] ${source.name}: ${count} vagas atualizadas.`);
        sourceProgress.set(id, { id, status: "OK", jobsFound: count });
      });
      writes = write.catch(() => {});
      await write;
    } catch (error) {
      if (id === "programathor" && error instanceof ProgramathorAccessError) {
        const attempt = await collectProgramathorIndex(sourceSignal).then((indexed) => ({
          indexed, diagnostic: indexed?.length === 0 ? "O índice não retornou links diretos de anúncios." : undefined,
        })).catch((failure) => {
          const diagnostic = failure instanceof CatalogSourceError ? failure.message : "Falha ao iniciar a busca indexada.";
          console.warn("[catálogo] Programathor:", diagnostic);
          return { indexed: null, diagnostic };
        });
        const { indexed, diagnostic } = attempt;
        if (indexed?.length) {
          sourceProgress.set(id, { id, status: "INDEXED", jobsFound: 0, indexedLinks: indexed, error: error.message });
          return;
        }
        if (diagnostic) {
          sourceProgress.set(id, { id, status: "ERROR", jobsFound: 0,
            error: `${error.message} ${diagnostic}` });
          return;
        }
      }
      const message = error instanceof CatalogSourceError ? error.message : undefined;
      const status = error instanceof IndeedPendingError ? "PENDING" : "ERROR";
      sourceProgress.set(id, { id, status, jobsFound: 0, ...(message ? { error: message } : {}) });
      if (status === "ERROR") console.error(`[catálogo] ${source.name}: falha na coleta.`, message ?? (error instanceof Error ? error.name : ""));
    }
  }));

  let statusSynced = true;
  if (!resumeOnly) {
    statusSynced = await syncJobicyStatus(signal, lastSeenAt).then(() => true).catch(() => {
      console.error("[catálogo] Não foi possível atualizar a disponibilidade do Jobicy.");
      return false;
    });
    await prisma.catalogJob.deleteMany({
      where: { lastSeenAt: { lt: catalogRecentSince(lastSeenAt) }, applications: { none: {} } },
    });
    await prisma.catalogRun.deleteMany({ where: { finishedAt: { lt: new Date(lastSeenAt.getTime() - 30 * 86400_000) } } });
  }
  const results = [...sourceProgress.values()];
  if (results.length) await prisma.catalogRun.create({ data: { sources: results } });
  if (results.some(({ status }) => status === "PENDING")) return "PENDING";
  const successful = results.filter(({ status }) => status === "OK").length;
  if (!successful && results.length) return "FAILED";
  return successful === results.length && statusSynced ? "SUCCESS" : "PARTIAL";
}

const collectionId = 1;

export async function collectionStatus(accountId?: string) {
  const now = new Date();
  const [state, indeed] = await Promise.all([
    prisma.catalogCollection.findUnique({ where: { id: collectionId } }),
    accountId && configuredCatalogSources().some(({ id, enabled }) => id === "indeed" && enabled)
      ? readIndeedState(accountId, now) : null,
  ]);
  const indeedPending = Boolean(indeed?.snapshotId);
  const running = state?.status === "RUNNING" && state.leaseUntil > now;
  const runStatus = state?.status === "RUNNING" && !running ? "FAILED" : state?.status;
  const status = running ? "RUNNING" : indeedPending ? "PENDING" : runStatus === "PENDING" ? "PARTIAL" : runStatus ?? "IDLE";
  const sources = running && activeProgress ? [...activeProgress.sources.values()].filter(
    ({ id }) => id !== "indeed" || activeProgress?.accountId === accountId,
  ) : [];
  if (indeedPending && !sources.some(({ id }) => id === "indeed")) {
    sources.push({ id: "indeed", status: "PENDING", jobsFound: 0 });
  }
  return { status, retryAfter: state?.retryAfter ?? null, indeedPending, sources };
}

export async function startCollection(accountId?: string, resumeOnly = false) {
  const now = new Date();
  if (resumeOnly) {
    const state = await collectionStatus(accountId);
    if (!state.indeedPending || state.status === "RUNNING") return { state, completion: null };
  }
  const idle = new Date(0);
  const leaseUntil = new Date(now.getTime() + collectionLimitMs + 60_000);
  const retryAfter = new Date(now.getTime() + cooldownMs);
  await prisma.catalogCollection.createMany({
    data: [{ id: collectionId, status: "IDLE", leaseUntil: idle, retryAfter: idle }],
    skipDuplicates: true,
  });
  const claimed = await prisma.catalogCollection.updateMany({
    where: { id: collectionId, leaseUntil: { lte: now }, ...(resumeOnly ? {} : { retryAfter: { lte: now } }) },
    data: { status: "RUNNING", leaseUntil, ...(resumeOnly ? {} : { retryAfter }) },
  });
  if (!claimed.count) return { state: await collectionStatus(accountId), completion: null };

  const progress: CollectionProgress = { accountId, sources: new Map() };
  activeProgress = progress;
  const completion = (async () => {
    const status = await collect(progress, resumeOnly).catch(() => {
      console.error("[catálogo] Falha ao atualizar o catálogo.");
      return "FAILED";
    });
    await prisma.catalogCollection.updateMany({
      where: { id: collectionId, leaseUntil, status: "RUNNING" },
      data: { status, leaseUntil: idle },
    });
    return status;
  })().catch(() => {
    console.error("[catálogo] Falha ao registrar o resultado da coleta.");
    return "FAILED";
  }).finally(() => {
    if (activeProgress === progress) activeProgress = undefined;
  });

  return { state: await collectionStatus(accountId), completion };
}
