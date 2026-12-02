import { sources } from "../sources/index.js";
import { collectIndeedScraper, type IndeedCheckpoint } from "../sources/indeed-scraper.js";

const defaultGupyTerms = [
  "desenvolvimento de software", "administrativo", "vendas", "financeiro", "enfermagem",
  "educação", "logística", "marketing", "atendimento", "engenharia", "recursos humanos", "operações",
];
export function configuredCatalogSources(profileSearchTerms: readonly string[] = []) {
  const configuredTerms = (process.env.CATALOG_GUPY_TERMS ?? "").split(",").map((term) => term.trim()).filter(Boolean);
  return sources.map((adapter) => {
    const needsToken = adapter.id === "indeed" && !process.env.BRIGHTDATA_API_TOKEN?.trim();
    const indeed = adapter.id === "indeed";
    const needsActivation = indeed && process.env.BRIGHTDATA_INDEED_SCRAPER_ENABLED !== "1";
    const terms = adapter.id === "gupy" ? [...new Set(configuredTerms.length ? configuredTerms.slice(0, 12) : [...profileSearchTerms, ...defaultGupyTerms])]
      : undefined;
    return {
      id: adapter.id, name: adapter.name,
      enabled: adapter.enabled && !needsToken && !needsActivation,
      note: needsToken ? "Configure BRIGHTDATA_API_TOKEN no servidor."
        : needsActivation ? "Confirme a cota gratuita e habilite BRIGHTDATA_INDEED_SCRAPER_ENABLED no servidor."
        : indeed ? "Indeed Scraper API. Até duas buscas com vagas por dia por conta." : adapter.note,
      collect: (signal: AbortSignal, checkpoint?: IndeedCheckpoint) => indeed
        ? collectIndeedScraper(process.env.BRIGHTDATA_API_TOKEN!.trim().replace(/^Bearer\s+/i, ""), signal, checkpoint)
        : adapter.collect({ signal, strict: true, terms }),
    };
  });
}
