const stopWords = new Set(
  ("para pelo pela pelos pelas com dos das uma uns umas por que como mais seu sua seus suas tem nos nas aos isso esta este esse essa entre sobre vaga vagas candidato empresa trabalho atividades experiencia requisitos conhecimento necessario desejavel area anos the and for with from this that are our your you will have has job work experience skills required about www email telefone " +
    "auxiliar assistente analista tecnico tecnica especialista junior pleno senior remoto presencial hibrido equipe time processos processo sistema sistemas solucao solucoes responsabilidade responsabilidades oportunidade oportunidades beneficios colaboracao profissional profissionais desenvolvimento suporte").split(" "),
);

const occupations = [
  { search: "desenvolvimento de software", title: /\b(?:desenvolvedora?|programadora?|software engineer|engenheir[oa] de software|full stack|fullstack|backend|frontend|back end|front end)\b/, activity: /\b(?:desenvolvimento de software|implementacao de apis?|desenvolvimento de aplicacoes)\b/ },
  { search: "dados e business intelligence", title: /\b(?:analista de dados|cientista de dados|engenheir[oa] de dados|data (?:analyst|engineer|scientist)|business intelligence)\b/, activity: /\b(?:analise de dados|modelagem de dados|pipelines? de dados)\b/ },
  { search: "suporte de TI", title: /\b(?:suporte (?:tecnico|de ti)|help desk|service desk|infraestrutura de ti|devops|sre)\b/, activity: /\b(?:administracao de servidores|resolucao de incidentes|suporte tecnico)\b/ },
  { search: "vendas", title: /\b(?:(?:auxiliar|assistente|analista|consultor|supervisor|gerente) (?:de vendas|comercial)|vendedor[a]?|sales (?:representative|executive))\b/, activity: /\b(?:prospeccao de clientes|negociacao comercial|metas de vendas|fechamento de vendas)\b/ },
  { search: "contabilidade e financeiro", title: /\b(?:contadora?|contabil|fiscal|financeir[oa]|accountant|financial analyst)\b/, activity: /\b(?:conciliacao bancaria|balanco patrimonial|contas a pagar|contas a receber|planejamento financeiro)\b/ },
  { search: "enfermagem", title: /\b(?:enfermeir[oa]|enfermagem|nurse)\b/, activity: /\b(?:triagem neonatal|assistencia de enfermagem|administracao de medicamentos)\b/ },
  { search: "atendimento ao cliente", title: /\b(?:atendimento ao cliente|atendente|customer (?:support|success)|suporte ao cliente)\b/, profileTitle: /\b(?:atendente|analista de atendimento|customer (?:support|success))\b/, activity: /\b(?:atendimento ao cliente|resolucao de chamados|retencao de clientes)\b/ },
  { search: "logística", title: /\b(?:logistica|estoquista|almoxarife|expedicao|supply chain)\b/, activity: /\b(?:gestao de estoque|controle de inventario|roteirizacao de entregas)\b/ },
  { search: "marketing", title: /\b(?:marketing|social media|publicitario|copywriter)\b/, activity: /\b(?:gestao de campanhas|midia paga|marketing digital)\b/ },
];

function normalizeText(text: string) {
  return text.slice(0, 50_000).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/https?:\/\/\S+|\S+@\S+|<[^>]+>/g, " ")
    .replace(/\bnode[.\s]?js\b/g, "nodejs")
    .replace(/\bfull[ -]?stack\b/g, "fullstack")
    .replace(/[^a-z0-9+#]+/g, " ").trim();
}

function words(text: string) {
  return [...text.matchAll(/(?:^| )([a-z][a-z0-9+#]{1,})/g)]
    .map(([, word]) => word!.length > 4 ? word!.replace(/s$/, "") : word!);
}

function evidence(text: string) {
  const tokens = words(text);
  const terms = new Set(tokens.filter((term) => !stopWords.has(term)));
  const phrases = new Set(tokens.slice(1).flatMap((term, index) => {
    const previous = tokens[index]!;
    return terms.has(previous) && terms.has(term) ? [previous + " " + term] : [];
  }));
  return { terms, phrases };
}

export function catalogProfileSearchTerms(resume: string) {
  const profile = normalizeText(resume);
  return occupations.filter(({ title, profileTitle, activity }) => (profileTitle ?? title).test(profile) || activity.test(profile))
    .slice(0, 2).map(({ search }) => search);
}

export const highMatchScore = 70;

export function catalogScorer(resume: string) {
  const profile = normalizeText(resume);
  const known = evidence(profile);
  return (job: { title: string; description: string }) => {
    const title = normalizeText(job.title);
    const heading = evidence(title);
    const description = evidence(normalizeText(job.description));
    const areas = occupations.filter(({ title: role }) => role.test(title));
    const roleMatch = areas.some(({ title: role, profileTitle }) => (profileTitle ?? role).test(profile));
    const transferable = areas.some(({ activity }) => activity.test(profile));
    const titleTerms = [...heading.terms].filter((term) => known.terms.has(term));
    const titlePhrase = [...heading.phrases].some((phrase) => known.phrases.has(phrase));
    const activities = [...description.phrases].filter((phrase) => known.phrases.has(phrase) && !heading.phrases.has(phrase));
    const skills = [...new Set([...titleTerms, ...[...description.terms].filter((term) => known.terms.has(term))])];
    const rolePoints = roleMatch ? 45 + (titlePhrase ? 5 : 0)
      : transferable ? 40 : areas.length ? 0 : titlePhrase ? 45 : titleTerms.length >= 2 ? 32 : 0;
    const activityPoints = Math.min(20, activities.length * 10);
    const skillPoints = Math.min(30, skills.length * 8);
    return {
      score: rolePoints + activityPoints + skillPoints,
      terms: skills.slice(0, 8),
      reasons: [
        ...(roleMatch ? ["Cargo ou área profissional compatível"] : transferable ? ["Experiência transferível para a área da vaga"] :
          titlePhrase && !areas.length ? ["Título compatível com o currículo"] : []),
        ...activities.slice(0, 3).map((phrase) => `Atividade ou competência em comum: ${phrase}`),
        ...skills.slice(0, 4).map((term) => `Competência ou termo em comum: ${term}`),
      ],
      breakdown: [
        { category: "Cargo e área profissional", points: rolePoints, maxPoints: 50 },
        { category: "Atividades e experiência", points: activityPoints, maxPoints: 20 },
        { category: "Competências em comum", points: skillPoints, maxPoints: 30 },
      ],
    };
  };
}

export function rankCatalog<T extends { title: string; description: string }>(resume: string, jobs: T[]) {
  const score = catalogScorer(resume);
  return jobs.flatMap(({ description, ...job }) => {
    const match = score({ title: job.title, description });
    return match.score ? [{ ...job, ...match }] : [];
  }).sort((a, b) => b.score - a.score).slice(0, 50);
}
