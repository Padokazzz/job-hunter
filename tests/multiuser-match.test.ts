import assert from "node:assert/strict";
import test from "node:test";
import { catalogProfileSearchTerms, catalogScorer, highMatchScore, rankCatalog } from "../src/multiuser/match.js";

test("recomenda vagas conforme o currículo em áreas distintas", () => {
  const jobs = [
    { id: "saude", title: "Enfermeira pediátrica", description: "Triagem neonatal e acompanhamento de pacientes" },
    { id: "contabilidade", title: "Analista contábil", description: "Contabilidade tributária e balanço patrimonial" },
  ];
  const nursing = rankCatalog("Enfermeira pediátrica, triagem de pacientes", jobs);
  const accounting = rankCatalog("Analista contabil, balanco patrimonial", jobs);
  assert.deepEqual(nursing.map(({ id }) => id), ["saude"]);
  assert.deepEqual(accounting.map(({ id }) => id), ["contabilidade"]);
  assert.ok(accounting[0]?.terms.includes("contabil"));
  assert.equal("description" in (accounting[0] ?? {}), false);
});

test("não confunde software para vendas com experiência em um cargo comercial", () => {
  const resume = "Desenvolvedor backend Node.js e TypeScript. APIs REST, testes automatizados, PostgreSQL e sistema de vendas.";
  const score = catalogScorer(resume);
  const backend = score({ title: "Desenvolvedor Backend Node.js", description: "APIs REST com PostgreSQL e testes automatizados em TypeScript." });
  const sales = score({ title: "Auxiliar de Vendas", description: "Atendimento presencial, prospecção de clientes e metas de vendas." });
  assert.ok(backend.score >= highMatchScore);
  assert.ok(sales.score < highMatchScore);
  assert.equal(sales.breakdown[0]?.points, 0);
  assert.equal(backend.breakdown.reduce((sum, item) => sum + item.points, 0), backend.score);
  assert.deepEqual(catalogProfileSearchTerms(resume), ["desenvolvimento de software"]);
});

test("reconhece atividades transferíveis para outra área sem exigir o mesmo cargo no currículo", () => {
  const score = catalogScorer("Desenvolvedor. Atendimento ao cliente, resolução de chamados e implantação assistida.");
  const match = score({ title: "Atendente", description: "Atendimento ao cliente, resolução de chamados e implantação assistida." });
  assert.ok(match.score >= highMatchScore);
  assert.ok(match.reasons.includes("Experiência transferível para a área da vaga"));
});

test("não dá aderência sem currículo", () => {
  assert.equal(catalogScorer("")({ title: "Desenvolvedor backend", description: "APIs e PostgreSQL." }).score, 0);
});
