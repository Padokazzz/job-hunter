import type { RawJob } from "../jobs/normalize.js";
import { CatalogSourceError, sourceTimeout, type CollectionOptions, type SourceAdapter } from "./types.js";
import { setTimeout as delay } from "node:timers/promises";
import { callMcpTool, McpRequestError, McpTimeoutError } from "../mcp/http-client.js";
import { logger } from "../shared/logger.js";

// Coletor dedicado do Programathor (portal BR de vagas de tecnologia).
// O HTML e server-rendered: cada vaga e um <a href="/jobs/<id>-<slug>">
// que envolve o card com titulo (<h3>), empresa (alt da img), local/
// senioridade/contrato (spans) e tags de tecnologia. Segue a paginacao.
const BASE = "https://programathor.com.br";

export class ProgramathorAccessError extends CatalogSourceError {}

export type ProgramathorIndexedLink = {
  title: string;
  url: string;
};

export function parseProgramathorIndex(result: unknown): ProgramathorIndexedLink[] {
  const organic = (result as { organic?: unknown } | null)?.organic;
  if (!Array.isArray(organic)) throw new CatalogSourceError("A Bright Data retornou uma busca indexada em formato inesperado.");
  const links = new Map<string, ProgramathorIndexedLink>();
  for (const row of organic) {
    if (typeof row?.link !== "string" || typeof row?.title !== "string" || !URL.canParse(row.link)) continue;
    const url = new URL(row.link);
    if (url.origin !== BASE || url.username || url.password || !/^\/jobs\/\d+-[a-z0-9-]+\/?$/i.test(url.pathname)) continue;
    const title = row.title.trim().slice(0, 300);
    if (!title) continue;
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/$/, "");
    links.set(url.pathname, { title, url: url.href });
    if (links.size >= 10) break;
  }
  return [...links.values()];
}

export async function searchProgramathorIndex(token: string, signal: AbortSignal) {
  try {
    const result = await callMcpTool({
      url: "https://mcp.brightdata.com/mcp", token,
      signal: sourceTimeout(signal, 65_000), timeoutMs: 58_000,
      tool: "search_engine",
      args: { query: "site:programathor.com.br/jobs/ -inurl:page", engine: "google" },
    });
    return parseProgramathorIndex(result);
  } catch (error) {
    if (error instanceof CatalogSourceError) throw error;
    if (error instanceof McpTimeoutError) {
      const stage = error.method === "tools/call" ? "ao consultar o índice" : "ao abrir a sessão MCP";
      throw new CatalogSourceError(`A Bright Data excedeu o tempo limite ${stage}.`);
    }
    if (error instanceof McpRequestError && error.status) {
      throw new CatalogSourceError(`A Bright Data retornou HTTP ${error.status} na busca indexada.`);
    }
    throw new CatalogSourceError("Falha ao consultar o índice da Bright Data.");
  }
}

function decodeEntities(s: string | undefined): string {
  if (!s) return "";
  return s
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&aacute;/g, "á").replace(/&eacute;/g, "é").replace(/&iacute;/g, "í")
    .replace(/&oacute;/g, "ó").replace(/&uacute;/g, "ú").replace(/&ccedil;/g, "ç")
    .replace(/&atilde;/g, "ã").replace(/&otilde;/g, "õ").replace(/&ntilde;/g, "ñ")
    .replace(/&#(\d+);/g, (_m, n) => {
      const point = Number(n);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : "";
    })
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCard(path: string, inner: string): RawJob | null {
  const idM = path.match(/\/jobs\/(\d+)-/);
  const externalId = idM && idM[1] ? idM[1] : path;
  const url = BASE + path;

  const titleM = inner.match(/<h3[^>]*>([^<]+)<\/h3>/i);
  const title = titleM ? decodeEntities(titleM[1]) : "";
  if (!title) return null;

  let location = "";
  let seniority = "";
  let contract = "";
  let company = "Desconhecida";
  const iconSpans = inner.matchAll(/<i class='[^']*fa-(?:map-marker-alt|chart-bar|file-alt|briefcase)[^']*'><\/i>([^<]+)</gi);
  for (const m of iconSpans) {
    const icon = m[0];
    const val = decodeEntities(m[1]);
    if (icon.includes("map-marker-alt")) location = val;
    else if (icon.includes("chart-bar")) seniority = val;
    else if (icon.includes("file-alt")) contract = val;
    else if (icon.includes("briefcase")) company = val; // nome canônico da empresa
  }

  // Fallback: nome da empresa também vem no alt do logo (quando presente).
  if (!company || company === "Desconhecida") {
    const imgM = inner.match(/<img[^>]*alt="([^"]+)"/i);
    if (imgM) company = decodeEntities(imgM[1]);
  }

  const tags = [...inner.matchAll(/<span class='tag-list background-gray'>([^<]+)<\/span>/gi)]
    .map((m) => decodeEntities(m[1]))
    .filter(Boolean);

  const description = [title, seniority, contract, location, ...tags].join(". ");

  return {
    source: "programathor",
    externalId,
    url,
    company,
    title,
    description,
    location,
    employmentType: contract || null,
    salaryMin: null,
    salaryMax: null,
    currency: "BRL",
    publishedAt: null,
  };
}

const LISTING = /<a\b[^>]*\bhref\s*=\s*(["'])(\/jobs\/\d+-[^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;

async function fetchPage(url: string, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        signal: sourceTimeout(signal),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; JobHunterBot/1.0)" },
      });
      if (response.ok) return await response.text();
      void response.body?.cancel().catch(() => {});
      if (response.status === 403) {
        const ray = response.headers.get("cf-ray") ?? "";
        const edge = /^[a-f0-9]{8,32}(?:-[A-Z]{3})?$/.test(ray) ? ray : undefined;
        const cloudflare = response.headers.get("server")?.toLowerCase() === "cloudflare";
        const challenge = response.headers.get("cf-mitigated") === "challenge";
        const { pathname } = new URL(url);
        logger.warn(`[programathor] HTTP 403 em ${pathname}` +
          (cloudflare ? " via Cloudflare" : "") + (challenge ? " (desafio confirmado)" : "") +
          (edge ? ` | CF-Ray: ${edge}` : ""));
        throw new ProgramathorAccessError(challenge
          ? "A Cloudflare do Programathor exigiu verificação para acessar as vagas (HTTP 403)."
          : "O Programathor recusou o acesso do servidor (HTTP 403).");
      }
      const message = response.status === 429 ? "O Programathor limitou as consultas (HTTP 429)."
          : `O Programathor retornou HTTP ${response.status}.`;
      if (response.status < 500 || attempt === 1) throw new CatalogSourceError(message);
    } catch (error) {
      if (error instanceof CatalogSourceError) throw error;
      if (signal?.aborted || attempt === 1) {
        const timeout = signal?.aborted || (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name));
        throw new CatalogSourceError(timeout ? "Tempo limite ao consultar o Programathor." : "Falha de conexão com o Programathor.");
      }
    }
    if (signal?.aborted) throw new CatalogSourceError("Tempo limite ao consultar o Programathor.");
    await delay(400);
  }
  throw new CatalogSourceError("Falha de conexão com o Programathor.");
}

export class ProgramathorSource implements SourceAdapter {
  readonly id = "programathor";
  readonly name = "Programathor";
  readonly enabled = true;
  note = "Coletor HTML dedicado do Programathor (BR) com paginacao.";

  async collect({ strict, signal }: CollectionOptions = {}): Promise<RawJob[]> {
    const jobs = new Map<string, RawJob>();
    for (let page = 1; page <= 5; page++) {
      try {
        const html = await fetchPage(`${BASE}/jobs${page > 1 ? `/page/${page}` : ""}`, signal);
        const before = jobs.size;
        for (const [, , path, card] of html.matchAll(LISTING)) {
          const job = parseCard(path ?? "", card ?? "");
          if (job) jobs.set(job.externalId, job);
        }
        if (jobs.size === before) {
          if (!jobs.size) throw new CatalogSourceError("Nenhum cartão de vaga reconhecido no Programathor.");
          break;
        }
      } catch (error) {
        if (!jobs.size && strict) throw error;
        logger.warn(`[programathor] Página ${page}: ${error instanceof CatalogSourceError ? error.message : "falha ao ler a listagem."}`);
        break;
      }
    }
    logger.info(`[programathor] ${jobs.size} vagas extraidas`);
    return [...jobs.values()];
  }
}
