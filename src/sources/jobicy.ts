import type { RawJob } from "../jobs/normalize.js";
import type { SourceAdapter } from "./types.js";
import { logger } from "../shared/logger.js";

// Jobicy: API publica de vagas 100% remotas (jobicy.com/api/v2/remote-jobs).
// Sem auth. O filtro global tech+remoto e aplicado a posteriori.
const API = "https://jobicy.com/api/v2/remote-jobs?count=100";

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
    url,
    company,
    title,
    description,
    location,
    workModel: "REMOTE",
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    currency: "USD",
    publishedAt: null,
  };
}

export class JobicySource implements SourceAdapter {
  readonly id = "jobicy";
  readonly name = "Jobicy";
  readonly enabled = true;
  note = "API publica jobicy.com (vagas remotas). Sem auth.";

  async collect(strict = false, signal?: AbortSignal): Promise<RawJob[]> {
    try {
      const timeout = AbortSignal.timeout(20_000);
      const res = await fetch(API, {
        headers: { "User-Agent": "job-hunter/0.1" }, signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      if (!res.ok) {
        if (strict) throw new Error(`HTTP ${res.status}`);
        logger.warn(`[jobicy] HTTP ${res.status}`);
        return [];
      }
      const json = (await res.json()) as { jobs?: unknown[] };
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
