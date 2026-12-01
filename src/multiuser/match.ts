const stopWords = new Set(
  "para pelo pela pelos pelas com dos das uma uns umas por que como mais seu sua seus suas tem nos nas aos isso esta este esse essa entre sobre vaga vagas candidato empresa trabalho atividades experiencia requisitos conhecimento necessario desejavel area anos the and for with from this that are our your you will have has job work experience skills required about www email telefone".split(" "),
);

function terms(text: string): Set<string> {
  const normalized = text.slice(0, 50_000).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/https?:\/\/\S+|\S+@\S+/g, " ").replace(/<[^>]+>/g, " ");
  return new Set((normalized.match(/\b[a-z][a-z0-9+#]{2,}/g) ?? [])
    .map((term) => term.length > 4 ? term.replace(/s$/, "") : term)
    .filter((term) => !stopWords.has(term)));
}

export function rankCatalog<T extends { title: string; description: string }>(resume: string, jobs: T[]) {
  const profile = terms(resume);
  return jobs.flatMap(({ description, ...job }) => {
    const title = terms(job.title);
    const keywords = terms(description);
    for (const term of title) keywords.delete(term);
    const matchedTitle = [...title].filter((term) => profile.has(term));
    const matchedDescription = [...keywords].filter((term) => profile.has(term));
    if (!matchedTitle.length && matchedDescription.length < 2) return [];
    const score = Math.round(
      60 * matchedTitle.length / Math.max(1, title.size) +
      40 * matchedDescription.length / Math.max(1, keywords.size),
    );
    return [{ ...job, score: Math.max(1, score), terms: [...matchedTitle, ...matchedDescription].slice(0, 8) }];
  }).sort((a, b) => b.score - a.score).slice(0, 50);
}
