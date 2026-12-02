import type { RawJob } from "../jobs/normalize.js";
import { CatalogSourceError, type CollectionOptions, type SourceAdapter } from "./types.js";
import { logger } from "../shared/logger.js";
import { callMcpTool, McpRequestError, McpTimeoutError } from "../mcp/http-client.js";

// Usa as ferramentas de páginas e busca pública do MCP da Bright Data.
const BD_URL = "https://mcp.brightdata.com/mcp";
const QUERIES = [
  "flutter",
  "desenvolvedor .net",
  "node js",
  "typescript",
  "react",
  "fullstack",
  "backend",
  "sql server",
  "aws",
];

// Mantido para o teste de parser legado.
interface IndeedStruct {
  title: string;
  href: string;
  company: string;
  location: string;
  description: string;
}
function resolveUrl(href: string): string {
  if (!href) return "";
  if (href.startsWith("http")) return href;
  const m = href.match(/[?&]jk=([^&]+)/);
  if (m) return `https://br.indeed.com/jobs/view?jk=${m[1]}`;
  return "https://br.indeed.com" + href;
}
export function parseIndeedCard(c: IndeedStruct): RawJob | null {
  if (!c.title || !c.href) return null;
  const url = resolveUrl(c.href);
  const description = [c.location, c.description].filter(Boolean).join(". ").trim();
  return {
    source: "indeed",
    externalId: url,
    url,
    company: c.company || "Desconhecida",
    title: c.title,
    description,
    location: c.location || undefined,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    currency: "USD",
    publishedAt: null,
  };
}

function stripMd(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function unwrap(md: string): string {
  const w = md.match(/BEGIN=====\n([\s\S]*?)\n=====UNTRUSTED/);
  return w?.[1] ?? md;
}

export function indeedJobUrl(href: string, base = "https://www.indeed.com") {
  if (!URL.canParse(href, base)) return null;
  const url = new URL(href, base);
  if (url.protocol !== "https:" || !["www.indeed.com", "indeed.com", "br.indeed.com"].includes(url.hostname) ||
      url.username || url.password || !/^\/(?:rc\/clk|pagead\/clk|viewjob|jobs\/view(?:\/[^/]+)?)$/.test(url.pathname)) return null;
  const id = url.searchParams.get("jk");
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const host = url.hostname === "br.indeed.com" ? url.hostname : "www.indeed.com";
  return `https://${host}/viewjob?jk=${id}`;
}

// Extrai vagas do markdown de uma pagina de busca do Indeed.
export function parseIndeedMarkdown(md: string): RawJob[] {
  // O markdown escapa '&' como '\&'; normalizamos para extrair o jk limpo.
  const body = unwrap(md).replace(/\\&/g, "&");
  const titleRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  const titles: { title: string; url: string; pos: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = titleRe.exec(body))) {
    const title = m[1];
    const jkUrl = m[2];
    if (!title || !jkUrl) continue;
    const url = indeedJobUrl(jkUrl);
    if (url) titles.push({ title: title.trim(), url, pos: m.index });
  }
  const footerRe = /View all \[([^\]]+) jobs in ([^\]]+)\]/g;
  const footers: { company: string; location: string; pos: number }[] = [];
  while ((m = footerRe.exec(body))) {
    const company = m[1];
    const location = m[2];
    if (!company || !location) continue;
    footers.push({ company: company.trim(), location: location.trim(), pos: m.index });
  }

  const jobs: RawJob[] = [];
  let fi = 0;
  for (const t of titles) {
    while (fi < footers.length) {
      const cand = footers[fi];
      if (cand && cand.pos > t.pos) break;
      fi++;
    }
    const f = footers[fi];
    const end = f?.pos ?? body.length;
    const chunk = stripMd(body.slice(t.pos, end)).replace(t.title, "").trim();
    const url = t.url;
    jobs.push({
      source: "indeed",
      externalId: url,
      url,
      company: f?.company || "Desconhecida",
      title: t.title,
      description: chunk,
      location: f?.location,
      workModel: "REMOTE",
      employmentType: null,
      salaryMin: null,
      salaryMax: null,
      currency: "USD",
      publishedAt: null,
    });
  }
  return jobs;
}

function markdownContent(result: unknown) {
  if (typeof result === "string") return result;
  const response = result as { content?: unknown } | null;
  return typeof response?.content === "string" ? response.content : "";
}

export function parseIndeedSearch(result: unknown): RawJob[] {
  const response = result as { organic?: unknown[]; organic_results?: unknown[]; results?: unknown[] } | null;
  const rows = Array.isArray(result) ? result : response?.organic ?? response?.organic_results ?? response?.results;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((item) => {
    const entry = item as { link?: unknown; url?: unknown; title?: unknown; description?: unknown; snippet?: unknown } | null;
    const link = entry?.link ?? entry?.url;
    if (typeof link !== "string" || typeof entry?.title !== "string") return [];
    const url = indeedJobUrl(link);
    const title = stripMd(entry.title).replace(/\s*[-|]\s*Indeed(?:\.com)?$/i, "").trim();
    if (!url || !title) return [];
    const description = entry.description ?? entry.snippet;
    return [{
      source: "indeed", externalId: url, url, title, company: "Desconhecida",
      description: typeof description === "string" ? stripMd(description) : "",
    }];
  });
}

export class IndeedCollectionError extends CatalogSourceError {}

function diagnose(error: unknown, tool?: string) {
  const status = error instanceof McpRequestError ? error.status : undefined;
  if (status === 401 || status === 403) {
    const stage = error instanceof McpRequestError && error.method === "tools/call" ? "na chamada da ferramenta" : "na conexão MCP";
    return new IndeedCollectionError(`Bright Data recusou o token ou a permissão ${stage} (HTTP ${status}).`);
  }
  if (status === 402 || status === 429) return new IndeedCollectionError("Limite de uso ou saldo da Bright Data atingido.");
  if (error instanceof McpTimeoutError) {
    const stage = error.method === "tools/call" && tool ? `ao executar ${tool}` : "ao abrir a sessão MCP";
    return new IndeedCollectionError(`A Bright Data excedeu o tempo limite ${stage}.`);
  }
  if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
    return new IndeedCollectionError(`A Bright Data excedeu o tempo limite${tool ? ` durante ${tool}` : ""}.`);
  }
  return new IndeedCollectionError("A Bright Data não retornou listagens do Indeed em um formato reconhecido.");
}

function stopsCollection(error: unknown) {
  if (!(error instanceof McpRequestError)) return false;
  return [401, 402, 429].includes(error.status ?? 0) ||
    (error.status === 403 && error.method !== "tools/call");
}

export class IndeedSource implements SourceAdapter {
  readonly id = "indeed";
  readonly name = "Indeed (Bright Data)";
  readonly enabled = true;
  note = "Vagas públicas via Bright Data. Requer BRIGHTDATA_API_TOKEN.";

  async collect({ strict, signal, terms }: CollectionOptions = {}): Promise<RawJob[]> {
    const token = process.env.BRIGHTDATA_API_TOKEN?.trim().replace(/^Bearer\s+/i, "");
    if (!token) {
      if (strict) throw new IndeedCollectionError("BRIGHTDATA_API_TOKEN não está configurado.");
      return [];
    }
    if (/\s|:\/\//.test(token)) {
      const error = new IndeedCollectionError("Configure somente a chave da API Bright Data, sem a URL do MCP.");
      if (strict) throw error;
      logger.warn(`[indeed] ${error.message}`);
      return [];
    }
    const jobs = new Map<string, RawJob>();
    const call = (tool: string, args: Record<string, unknown>, budget: number) => {
      const deadline = AbortSignal.timeout(budget);
      return callMcpTool({
        url: BD_URL, token, tool, args,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    };
    let failure: IndeedCollectionError | undefined;
    for (const q of terms ?? QUERIES) {
      if (signal?.aborted) break;
      try {
        const target = new URL("https://www.indeed.com/jobs");
        target.searchParams.set("q", q);
        if (!terms) target.searchParams.set("remotejob", "remote");
        target.searchParams.set("sort", "date");
        const result = await call("web_fetch", { url: target.href, format: "markdown" }, 9_000);
        const batch = parseIndeedMarkdown(markdownContent(result));
        for (const job of batch) jobs.set(job.url, terms ? { ...job, workModel: undefined } : job);
        if (batch.length) continue;
      } catch (error) {
        failure = diagnose(error, "web_fetch");
        if (stopsCollection(error)) break;
      }
      if (signal?.aborted) break;
      try {
        const result = await call("search_engine", {
          query: `site:indeed.com/viewjob ${q} ${terms ? "" : "remote"}`.trim(), time_range: "week",
        }, 18_000);
        for (const job of parseIndeedSearch(result)) jobs.set(job.url, job);
      } catch (error) {
        failure = diagnose(error, "search_engine");
        if (stopsCollection(error)) break;
      }
    }
    if (!jobs.size) {
      const error = failure ?? diagnose(undefined);
      if (strict) throw error;
      logger.warn(`[indeed] ${error.message}`);
    }
    return [...jobs.values()];
  }
}
