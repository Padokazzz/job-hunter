import { sources } from "../sources/index.js";

const defaultGupyTerms = [
  "desenvolvimento de software", "administrativo", "vendas", "financeiro", "enfermagem",
  "educação", "logística", "marketing", "atendimento", "engenharia", "recursos humanos", "operações",
];
const indeedTerms = ["software engineer", "customer support", "accounting", "healthcare", "sales", "operations"];

export function configuredCatalogSources() {
  const configuredTerms = (process.env.CATALOG_GUPY_TERMS ?? "").split(",").map((term) => term.trim()).filter(Boolean);
  return sources.map((adapter) => {
    const needsToken = adapter.id === "indeed" && !process.env.BRIGHTDATA_API_TOKEN?.trim();
    const terms = adapter.id === "gupy" ? [...new Set(configuredTerms.length ? configuredTerms : defaultGupyTerms)].slice(0, 12)
      : adapter.id === "indeed" ? indeedTerms : undefined;
    return {
      id: adapter.id, name: adapter.name,
      enabled: adapter.enabled && !needsToken,
      note: needsToken ? "Configure BRIGHTDATA_API_TOKEN no servidor." : adapter.note,
      collect: (signal: AbortSignal) => adapter.collect({ signal, strict: true, terms }),
    };
  });
}
