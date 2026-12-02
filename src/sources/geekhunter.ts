import type { RawJob } from "../jobs/normalize.js";
import { sourceTimeout, type CollectionOptions, type SourceAdapter } from "./types.js";
import { logger } from "../shared/logger.js";

// O portal público entrega cartões renderizados no HTML inicial.
const BASE = "https://www.geekhunter.com/pt/vagas";

interface RawCard {
  href: string;
  title: string;
  ps: string[];
  text: string[];
}

function humanizeCompany(slug: string): string {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function parseCard(c: RawCard): RawJob | null {
  if (!c.href || !c.title) return null;
  const slugMatch = c.href.match(/\/pt\/([^/]+)\/jobs\//);
  const companySlug = slugMatch ? slugMatch[1] : "";
  const externalIdMatch = c.href.match(/\/jobs\/(.+?)(?:[\?#]|$)/);
  const externalId = externalIdMatch && externalIdMatch[1] ? externalIdMatch[1] : c.href;

  const senRx = /est[aá]gio|trainee|j[uú]nior|pleno|s[eê]nior|gerente|tech\s*lead|coordenador|diretor|head|especialista|s[ée]nior/i;
  const modelRx = /remoto|h[íi]brido|presencial/i;
  const locRx = /brasil|,?\s*[a-z]{2},?\s*brasil| - /i;

  let seniority = "";
  let workModel = "";
  let location = "";
  for (const p of c.ps) {
    if (!seniority && senRx.test(p)) seniority = p;
    else if (!workModel && modelRx.test(p)) workModel = p;
    else if (!location && locRx.test(p) && !modelRx.test(p)) location = p;
  }

  // Habilidades: itens apos o cabecalho "Requisitos" ate "Publicada" (ou fim).
  const skills: string[] = [];
  const reqIdx = c.text.findIndex((t) => /requisitos/i.test(t));
  if (reqIdx >= 0) {
    for (let i = reqIdx + 1; i < c.text.length; i++) {
      const t = c.text[i];
      if (!t) continue;
      if (/publicada/i.test(t)) break;
      if (/^\+\d+/.test(t)) continue; // ex.: "+10"
      if (t.length <= 40) skills.push(t);
    }
  }

  // Descricao: paragrafo apos "Tarefas e Responsabilidades" ate "Requisitos".
  let description = c.ps.find((p) => p.length > 60) || c.title;
  const tasksIdx = c.text.findIndex((t) => /tarefas e responsabilidades/i.test(t));
  const reqIdx2 = c.text.findIndex((t) => /requisitos/i.test(t));
  if (tasksIdx >= 0 && reqIdx2 > tasksIdx) {
    description = c.text.slice(tasksIdx + 1, reqIdx2).join(" ");
  }

  const company = companySlug ? humanizeCompany(companySlug) : "Desconhecida";
  const techLine = skills.length ? "\nHabilidades: " + skills.join(", ") : "";
  // RawJob nao tem campos de senioridade/modelo/local, entao incluimos no
  // texto para que o normalize os detecte a partir da descricao.
  const metaLine = [seniority, workModel, location].filter(Boolean).join(". ");
  const descriptionFull = [metaLine, description, techLine].filter(Boolean).join(". ").trim();

  return {
    source: "geekhunter",
    externalId,
    url: c.href,
    company,
    title: c.title,
    description: descriptionFull,
    location: location || undefined,
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    currency: "BRL",
    publishedAt: null,
  };
}

function textFromHtml(value: string) {
  return value.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ").trim();
}

export function parseGeekHunterListing(html: string): RawJob[] {
  const jobs: RawJob[] = [];
  const cards = html.matchAll(/<li\b[^>]*\bid="job-[^"]+"[^>]*>([\s\S]*?)<\/li>/gi);
  for (const [, body = ""] of cards) {
    const heading = /<h3\b[^>]*>[\s\S]*?<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(body);
    if (!heading?.[1] || !heading[2] || !URL.canParse(heading[1], BASE)) continue;
    const href = new URL(heading[1], BASE);
    if (href.hostname !== new URL(BASE).hostname || href.protocol !== "https:") continue;
    const paragraphs = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(([, value = ""]) => textFromHtml(value)).filter(Boolean);
    const job = parseCard({ href: href.href, title: textFromHtml(heading[2]), ps: paragraphs, text: paragraphs });
    if (job) jobs.push(job);
  }
  return jobs;
}

export class GeekHunterSource implements SourceAdapter {
  readonly id = "geekhunter";
  readonly name = "GeekHunter";
  readonly enabled = true;
  note = "Vagas públicas da página da GeekHunter.";

  async collect({ strict, signal }: CollectionOptions = {}): Promise<RawJob[]> {
    try {
      const response = await fetch(BASE, { signal: sourceTimeout(signal) });
      if (!response.ok) throw new Error(`GeekHunter HTTP ${response.status}`);
      const jobs = parseGeekHunterListing(await response.text());
      if (!jobs.length) throw new Error("Nenhum cartão de vaga encontrado.");
      return jobs;
    } catch (error) {
      if (strict) throw error;
      logger.warn("[geekhunter] Falha ao ler as vagas públicas.");
      return [];
    }
  }
}
