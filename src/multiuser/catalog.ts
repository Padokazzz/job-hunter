import "../shared/env.js";
import { createHash } from "node:crypto";
import { prisma } from "../shared/db.js";
import { CatalogSourceError } from "../sources/types.js";
import { fetchJobicyStatuses } from "../sources/jobicy.js";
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

async function collect(accountId?: string) {
  const signal = AbortSignal.timeout(collectionLimitMs);
  const sources = configuredCatalogSources().filter((source) => source.enabled);
  const lastSeenAt = new Date();
  const results: { id: string; status: string; jobsFound: number; error?: string }[] = [];
  let successful = 0;
  // Fontes independentes usam I/O em paralelo, mas as gravações usam o pool em série.
  const sourceSignal = AbortSignal.any([signal, AbortSignal.timeout(110_000)]);
  const fetched = await Promise.allSettled(sources.map(async (source) => {
    if (source.id !== "indeed") return source.collect(sourceSignal);
    if (!accountId) return null;
    const checkpoint = await prepareIndeedCollection(accountId, lastSeenAt);
    return checkpoint ? source.collect(sourceSignal, checkpoint) : null;
  }));
  let attempted = 0;
  for (const [index, source] of sources.entries()) {
    const result = fetched[index];
    if (result?.status === "fulfilled" && result.value === null) continue;
    attempted++;
    try {
      if (result?.status !== "fulfilled" || result.value === null) throw result?.status === "rejected" ? result.reason : undefined;
      const count = await saveCatalog(result.value, lastSeenAt);
      if (source.id === "indeed" && accountId) await finishIndeedCollection(accountId, result.value, new Date());
      console.log(`[catálogo] ${source.name}: ${count} vagas atualizadas.`);
      successful++;
      results.push({ id: source.id, status: "OK", jobsFound: count });
    } catch (error) {
      const message = error instanceof CatalogSourceError ? error.message : undefined;
      results.push({ id: source.id, status: "ERROR", jobsFound: 0, ...(message ? { error: message } : {}) });
      console.error(`[catálogo] ${source.name}: falha na coleta.`, message ?? (error instanceof Error ? error.name : ""));
    }
  }
  const statusSynced = await syncJobicyStatus(signal, lastSeenAt).then(() => true).catch(() => {
    console.error("[catálogo] Não foi possível atualizar a disponibilidade do Jobicy.");
    return false;
  });
  await prisma.catalogJob.deleteMany({
    where: { lastSeenAt: { lt: catalogRecentSince(lastSeenAt) }, applications: { none: {} } },
  });
  await prisma.catalogRun.create({ data: { sources: results } });
  await prisma.catalogRun.deleteMany({ where: { finishedAt: { lt: new Date(lastSeenAt.getTime() - 30 * 86400_000) } } });
  if (!successful) return "FAILED";
  return successful === attempted && statusSynced ? "SUCCESS" : "PARTIAL";
}

const collectionId = 1;

export async function collectionStatus() {
  const state = await prisma.catalogCollection.findUnique({ where: { id: collectionId } });
  if (!state) return { status: "IDLE", retryAfter: null };
  const expired = state.status === "RUNNING" && state.leaseUntil <= new Date();
  return { status: expired ? "FAILED" : state.status, retryAfter: state.retryAfter };
}

export async function startCollection(accountId?: string) {
  const now = new Date();
  const idle = new Date(0);
  const leaseUntil = new Date(now.getTime() + collectionLimitMs + 60_000);
  await prisma.catalogCollection.createMany({
    data: [{ id: collectionId, status: "IDLE", leaseUntil: idle, retryAfter: idle }],
    skipDuplicates: true,
  });
  const claimed = await prisma.catalogCollection.updateMany({
    where: { id: collectionId, leaseUntil: { lte: now }, retryAfter: { lte: now } },
    data: { status: "RUNNING", leaseUntil, retryAfter: new Date(now.getTime() + cooldownMs) },
  });
  if (!claimed.count) return { state: await collectionStatus(), completion: null };

  const completion = (async () => {
    const status = await collect(accountId).catch(() => {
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
  });

  return { state: { status: "RUNNING", retryAfter: new Date(now.getTime() + cooldownMs) }, completion };
}
