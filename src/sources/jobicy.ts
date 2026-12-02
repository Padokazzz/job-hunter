import { parseDeadline } from "../jobs/deadline.js";
import type { RawJob } from "../jobs/normalize.js";
import { sourceTimeout, type CollectionOptions, type SourceAdapter } from "./types.js";
import { logger } from "../shared/logger.js";

// Jobicy: API publica de vagas 100% remotas (jobicy.com/api/v2/remote-jobs).
// Sem auth. O filtro global tech+remoto e aplicado a posteriori.
const API = "https://jobicy.com/api/jobs?count=100";

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export function parseJobicyJob(j: Record<string, unknown>): RawJob | null {
  const title = typeof j.jobTitle === "string" ? j.jobTitle.trim() : "";
  const url = typeof j.url === "string" ? j.url : "";
  if (!title || !url) return null;
  const company = typeof j.companyName === "string" ? j.companyName.trim() : "Desconhecida";
  const location = typeof j.jobGeo === "string" ? j.jobGeo.trim() : undefined;
  const description = [j.jobGeo, j.jobExcerpt, j.jobDescription]
    .filter((v): v is string => typeof v === "string")
    .map(stripHtml)
    .join(". ");
  return {
    source: "jobicy",
    externalId: url,
    sourcePostingId: typeof j.id === "number" && Number.isSafeInteger(j.id) && j.id > 0 ? String(j.id) : undefined,
    expiresAt: j.expiryDate === null ? null : parseDeadline(j.expiryDate) ?? undefined,
    url,
    company,
    title,
    description,
    location,
    workModel: "REMOTE",
    employmentType: null,
    salaryMin: typeof j.salaryMin === "number" && Number.isFinite(j.salaryMin) ? j.salaryMin : null,
    salaryMax: typeof j.salaryMax === "number" && Number.isFinite(j.salaryMax) ? j.salaryMax : null,
    currency: typeof j.salaryCurrency === "string" ? j.salaryCurrency : "USD",
    publishedAt: parseDeadline(j.pubDate),
  };
}

export async function fetchJobicyStatuses(ids: string[], signal: AbortSignal) {
  const query = new URL("https://jobicy.com/api/jobs/status");
  query.searchParams.set("ids", ids.join(","));
  const response = await fetch(query, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  if (!response.ok) throw new Error(`Jobicy status HTTP ${response.status}`);
  const result = await response.json() as { jobs?: { id: number; status: string }[] };
  if (!Array.isArray(result.jobs)) throw new Error("Resposta de status inválida do Jobicy.");
  return new Map(result.jobs.map(({ id, status }) => [String(id), status]));
}

export class JobicySource implements SourceAdapter {
  readonly id = "jobicy";
  readonly name = "Jobicy";
  readonly enabled = true;
  note = "API publica jobicy.com (vagas remotas). Sem auth.";

  async collect({ strict, signal }: CollectionOptions = {}): Promise<RawJob[]> {
    try {
      const res = await fetch(API, {
        headers: { "User-Agent": "job-hunter/0.1" }, signal: sourceTimeout(signal, 20_000),
      });
      if (!res.ok) {
        if (strict) throw new Error(`HTTP ${res.status}`);
        logger.warn(`[jobicy] HTTP ${res.status}`);
        return [];
      }
      const json = (await res.json()) as { jobs?: unknown[] };
      if (strict && !Array.isArray(json.jobs)) throw new Error("Resposta de vagas inválida.");
      const jobs = (json.jobs ?? [])
        .map((x) => parseJobicyJob(x as Record<string, unknown>))
        .filter((j): j is RawJob => j !== null);
      logger.info(`[jobicy] ${jobs.length} vagas`);
      return jobs;
    } catch (e) {
      if (strict) throw e;
      logger.error(`[jobicy] erro: ${(e as Error).message}`);
      return [];
    }
  }
}
