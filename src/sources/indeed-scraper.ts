import { setTimeout as delay } from "node:timers/promises";
import type { RawJob } from "../jobs/normalize.js";
import { indeedJobUrl } from "./indeed.js";
import { CatalogSourceError } from "./types.js";

const endpoint = "https://api.brightdata.com/datasets/v3/";

const terms = [
  "analista financeiro", "assistente administrativo", "atendimento ao cliente",
  "desenvolvedor", "vendas", "logística", "enfermagem", "engenharia",
];
const recordsPerInput = 10;

export function parseIndeedRecords(records: unknown[], now: Date): RawJob[] {
  return records.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    const url = typeof row.url === "string" ? indeedJobUrl(row.url) : null;
    if (!url?.startsWith("https://br.indeed.com/") || row.country !== "BR" ||
      typeof row.job_title !== "string" || !row.job_title.trim()) return [];
    const job: RawJob = {
      source: "indeed", externalId: url, url, title: row.job_title.trim(),
      company: typeof row.company_name === "string" && row.company_name.trim() ? row.company_name : "Desconhecida",
      description: typeof row.description_text === "string" ? row.description_text : "",
      location: typeof row.job_location === "string" ? row.job_location : typeof row.location === "string" ? row.location : undefined,
      currency: "BRL",
      expiresAt: row.is_expired === true ? now : row.is_expired === false ? null : undefined,
    };
    return [job];
  });
}

export class IndeedPendingError extends CatalogSourceError {}

export interface IndeedCheckpoint {
  snapshotId?: string;
  save?: (id: string) => Promise<void>;
  discard?: () => Promise<void>;
}

export async function collectIndeedScraper(token: string, signal: AbortSignal, checkpoint: IndeedCheckpoint = {}): Promise<RawJob[]> {
  if (/\s|:\/\//.test(token)) throw new CatalogSourceError("Configure BRIGHTDATA_API_TOKEN com a chave da API.");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const trigger = new URL("trigger", endpoint);
  trigger.search = new URLSearchParams({
    dataset_id: "gd_l4dx9j9sscpvs7no2", type: "discover_new", discover_by: "keyword",
    include_errors: "true", limit_per_input: String(recordsPerInput),
    limit_multiple_results: String(terms.length * recordsPerInput),
  }).toString();
  const request = async (url: URL, init?: RequestInit) => {
    const response = await fetch(url, { ...init, headers, signal, redirect: "error" });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (url.pathname !== trigger.pathname && [400, 401, 403, 404, 410].includes(response.status)) {
        await checkpoint.discard?.();
      }
      if ([402, 429].includes(response.status)) throw new CatalogSourceError(`Cota ou saldo da Bright Data indisponível (HTTP ${response.status}).`);
      throw new CatalogSourceError(`A API do Indeed retornou HTTP ${response.status}.`);
    }
    return response;
  };
  let snapshotId = checkpoint.snapshotId;
  try {
    if (!snapshotId) {
      const submitted = await (await request(trigger, {
        method: "POST",
        body: JSON.stringify(terms.map((keyword_search) => ({
          country: "BR", domain: "br.indeed.com", keyword_search,
          location: process.env.BRIGHTDATA_INDEED_LOCATION?.trim() || "São Paulo, SP",
          date_posted: "Last 7 days", posted_by: "", location_radius: "",
        }))),
      })).json();
      const id = submitted?.snapshot_id;
      if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) {
        throw new CatalogSourceError("A Bright Data não retornou um identificador de coleta.");
      }
      await checkpoint.save?.(id);
      snapshotId = id;
    }
    const progressUrl = new URL(`progress/${snapshotId}`, endpoint);
    for (;;) {
      const progress = await (await request(progressUrl)).json();
      if (progress?.status === "ready") break;
      if (["failed", "canceled", "cancelled", "expired"].includes(progress?.status)) {
        await checkpoint.discard?.();
      }
      if (!["starting", "running", "closing", "pending"].includes(progress?.status)) {
        throw new CatalogSourceError("A Bright Data encerrou a coleta do Indeed sem disponibilizar o resultado.");
      }
      await delay(5_000, undefined, { signal });
    }
    const snapshot = await (await request(new URL(`snapshot/${snapshotId}?format=json`, endpoint))).json();
    if (!Array.isArray(snapshot)) {
      if (["starting", "running", "closing", "pending"].includes(snapshot?.status)) {
        throw new IndeedPendingError("A Bright Data está preparando o resultado do Indeed.");
      }
      await checkpoint.discard?.();
      throw new CatalogSourceError("Formato do resultado do Indeed não reconhecido.");
    }
    const jobs = parseIndeedRecords(snapshot, new Date());
    if (!jobs.length && snapshot.some((row) => row?.error || row?.error_code)) {
      await checkpoint.discard?.();
      throw new CatalogSourceError("A Bright Data devolveu erros nas buscas do Indeed.");
    }
    return jobs;
  } catch (error) {
    if (error instanceof CatalogSourceError) throw error;
    if (signal.aborted) {
      if (snapshotId) throw new IndeedPendingError("A Bright Data está processando a busca do Indeed.");
      throw new CatalogSourceError("A Bright Data não respondeu ao iniciar a coleta do Indeed.");
    }
    throw new CatalogSourceError("Falha ao consultar a API do Indeed na Bright Data.");
  }
}
