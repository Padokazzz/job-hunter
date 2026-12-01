import assert from "node:assert/strict";
import test from "node:test";
import { rankCatalog } from "../src/multiuser/match.js";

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
