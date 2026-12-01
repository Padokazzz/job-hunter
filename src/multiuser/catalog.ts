import "../shared/env.js";
import { createHash } from "node:crypto";
import { prisma } from "../shared/db.js";
import { JobicySource } from "../sources/jobicy.js";
import { parseGupyJob } from "../sources/gupy.js";
import { callGupyTool } from "../mcp/gupy-mcp-client.js";
import type { RawJob } from "../jobs/normalize.js";

async function collectGupy(term: string, signal: AbortSignal) {
  const response = await callGupyTool("search_jobs", { term, limit: 50, sortBy: "relevance" }, signal) as
    { data?: { data?: Record<string, unknown>[] } } | null;
  if (!Array.isArray(response?.data?.data)) throw new Error("Resposta inválida da Gupy.");
  return response.data.data.map(parseGupyJob).filter((job) => job !== null);
}

async function saveCatalog(jobs: RawJob[], lastSeenAt: Date) {
  const records = new Map();
  for (const job of jobs) {
    if (typeof job.title !== "string" || typeof job.description !== "string" || typeof job.company !== "string") continue;
    const url = URL.canParse(job.url) ? new URL(job.url) : null;
    if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) continue;
    url.hash = "";
    const id = createHash("sha256").update(`${job.source}:${job.externalId}`).digest("hex");
    records.set(id, {
      id, source: job.source, url: url.href, lastSeenAt,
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

const cooldownMs = 5 * 60_000;
const collectionLimitMs = 3 * 60_000;

async function collect() {
  const signal = AbortSignal.timeout(collectionLimitMs);
  const terms = (process.env.CATALOG_GUPY_TERMS ?? "").split(",").map((term) => term.trim()).filter(Boolean);
  const sources = [
    { name: "Jobicy", fetch: () => new JobicySource().collect(true, signal) },
    ...[...new Set(terms)].map((term) => ({ name: `Gupy / ${term}`, fetch: () => collectGupy(term, signal) })),
  ];
  const lastSeenAt = new Date();
  let successful = 0;
  for (const source of sources) {
    if (signal.aborted) break;
    try {
      const jobs = await source.fetch();
      signal.throwIfAborted();
      const count = await saveCatalog(jobs, lastSeenAt);
      console.log(`[catálogo] ${source.name}: ${count} vagas atualizadas.`);
      successful++;
    } catch (error) {
      console.error(`[catálogo] ${source.name}: falha na coleta.`, error instanceof Error ? error.name : "");
    }
  }
  await prisma.catalogJob.deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - 7 * 86400_000) } } });
  if (!successful) return "FAILED";
  return successful === sources.length ? "SUCCESS" : "PARTIAL";
}

const collectionId = 1;

export async function collectionStatus() {
  const state = await prisma.catalogCollection.findUnique({ where: { id: collectionId } });
  if (!state) return { status: "IDLE", retryAfter: null };
  const expired = state.status === "RUNNING" && state.leaseUntil <= new Date();
  return { status: expired ? "FAILED" : state.status, retryAfter: state.retryAfter };
}

export async function startCollection() {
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
    const status = await collect().catch(() => {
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
