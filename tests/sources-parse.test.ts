import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseCard as parseGeekHunter, parseGeekHunterListing } from "../src/sources/geekhunter.js";
import { parseIndeedCard } from "../src/sources/indeed.js";
import { parseGupyJob } from "../src/sources/gupy.js";
import { parseRemotiveJob } from "../src/sources/remotive.js";
import { parseJobicyJob } from "../src/sources/jobicy.js";

describe("GeekHunter parseCard (browser)", () => {
  const card = {
    href: "https://www.geekhunter.com/pt/suprema-group/jobs/head-de-dados-1",
    title: "Head de Dados",
    ps: [
      "GERENTE", "PRESENCIAL", "Sorocaba, SP, Brasil",
      "Tarefas e Responsabilidades",
      "Sobre nós Somos uma empresa de iGaming.",
      "Requisitos", "Data Warehouse", "LGPD", "Streaming", "IaC", "SQL", "Python", "+10",
      "Publicada há 1 hora",
    ],
    text: [
      "Head de Dados", "GERENTE", "PRESENCIAL", "Sorocaba, SP, Brasil",
      "Tarefas e Responsabilidades",
      "Sobre nós Somos uma empresa de iGaming.",
      "Requisitos", "Data Warehouse", "LGPD", "Streaming", "IaC", "SQL", "Python", "+10",
      "Publicada há 1 hora",
    ],
  };

  test("mapeia campos do card renderizado", () => {
    const j = parseGeekHunter(card);
    assert.ok(j);
    assert.equal(j!.company, "Suprema Group");
    assert.equal(j!.externalId, "head-de-dados-1");
    assert.equal(j!.location, "Sorocaba, SP, Brasil");
    assert.ok(j!.description.includes("GERENTE"));
    assert.ok(j!.description.includes("Sobre nós"));
    assert.ok(j!.description.includes("Habilidades: Data Warehouse, LGPD"));
    assert.ok(!j!.description.includes("+10"));
  });

  test("ignora card sem titulo", () => {
    assert.equal(parseGeekHunter({ href: "", title: "", ps: [], text: [] }), null);
  });
});

describe("Indeed parseIndeedCard", () => {
  test("monta url de view a partir do jk", () => {
    const j = parseIndeedCard({
      title: "Desenvolvedor Node.js Remoto",
      href: "/rc/clk?jk=ABC123&x=1",
      company: "Acme",
      location: "Remoto",
      description: "Node, TypeScript",
    });
    assert.ok(j);
    assert.equal(j!.source, "indeed");
    assert.equal(j!.externalId, "https://br.indeed.com/jobs/view?jk=ABC123");
    assert.equal(j!.url, "https://br.indeed.com/jobs/view?jk=ABC123");
    assert.equal(j!.company, "Acme");
    assert.ok(j!.description.includes("Remoto"));
    assert.ok(j!.description.includes("TypeScript"));
  });

  test("ignora sem titulo/href", () => {
    assert.equal(parseIndeedCard({ title: "", href: "", company: "", location: "", description: "" }), null);
  });
});

describe("Gupy parseGupyJob (MCP)", () => {
  test("mapeia vaga do MCP", () => {
    const j = parseGupyJob({
      id: 123,
      name: "Dev .NET",
      careerPageName: "Empresa X",
      jobUrl: "https://vagas.exemplo.gupy.io/job/abc",
      city: "São Paulo",
      state: "São Paulo",
      workplaceType: "remote",
      description: "C# e .NET",
      type: "vacancy_type_effective",
      publishedDate: "2024-01-01T00:00:00.000Z",
    });
    assert.ok(j);
    assert.equal(j!.source, "gupy");
    assert.equal(j!.externalId, "123");
    assert.equal(j!.url, "https://vagas.exemplo.gupy.io/job/abc");
    assert.equal(j!.company, "Empresa X");
    assert.equal(j!.title, "Dev .NET");
    assert.ok(j!.description.includes("remote"));
    assert.ok(j!.description.includes("São Paulo"));
  });

  test("ignora sem id ou nome", () => {
    assert.equal(parseGupyJob({}), null);
    assert.equal(parseGupyJob({ id: 1 }), null);
  });
});

describe("Remotive parseRemotiveJob", () => {
  test("mapeia vaga remota", () => {
    const j = parseRemotiveJob({
      id: 2091105,
      url: "https://remotive.com/remote-jobs/flutter-dev",
      title: "Flutter Developer",
      company_name: "Acme",
      candidate_required_location: "Brazil",
      salary: "$2000/mo",
      description: "<p>Flutter e Dart</p>",
    });
    assert.ok(j);
    assert.equal(j!.source, "remotive");
    assert.equal(j!.title, "Flutter Developer");
    assert.equal(j!.company, "Acme");
    assert.equal(j!.location, "Brazil");
    assert.ok(j!.description.includes("Flutter"));
  });

  test("ignora sem titulo/url", () => {
    assert.equal(parseRemotiveJob({ title: "", url: "" }), null);
  });
});

describe("Jobicy parseJobicyJob", () => {
  test("mapeia vaga remota", () => {
    const j = parseJobicyJob({
      id: 151565,
      url: "https://jobicy.com/jobs/node-dev",
      jobTitle: "Node.js Engineer",
      companyName: "Globex",
      jobGeo: "Worldwide",
      jobExcerpt: "<p>Node.js e TypeScript</p>",
      jobDescription: "<p>Remote</p>",
    });
    assert.ok(j);
    assert.equal(j!.source, "jobicy");
    assert.equal(j!.title, "Node.js Engineer");
    assert.equal(j!.company, "Globex");
    assert.equal(j!.location, "Worldwide");
    assert.ok(j!.description.includes("Node.js"));
  });

  test("ignora sem titulo/url", () => {
    assert.equal(parseJobicyJob({ jobTitle: "", url: "" }), null);
  });
});

test("lê o último dia de inscrições da Gupy no horário de Brasília", () => {
  const job = { id: 91, name: "Enfermeira", applicationDeadline: "2026-12-22" };
  assert.equal(parseGupyJob(job)?.expiresAt?.toISOString(), "2026-12-23T02:59:59.999Z");
  assert.equal(parseGupyJob({ ...job, applicationDeadline: "2026-02-30" })?.expiresAt, undefined);
  assert.equal(parseGupyJob({ ...job, applicationDeadline: null })?.expiresAt, null);
});

test("lê o ID do Jobicy e preserva o instante de expiração", () => {
  const job = parseJobicyJob({
    id: 42, jobTitle: "Designer", url: "https://jobicy.com/jobs/42",
    expiryDate: "2026-12-22T23:59:59+01:00",
  });
  assert.equal(job?.sourcePostingId, "42");
  assert.equal(job?.expiresAt?.toISOString(), "2026-12-22T22:59:59.000Z");
});

test("extrai os cartões públicos da GeekHunter sem navegador e ignora outros domínios", () => {
  const jobs = parseGeekHunterListing(`
    <li id="job-1"><h3><a href="/pt/empresa/jobs/analista-1">Analista &amp; Consultor</a></h3>
    <p>Pleno</p><p>Remoto</p><p>Tarefas e Responsabilidades</p><p>Atendimento a clientes</p>
    <p>Requisitos</p><p>Zendesk</p></li>
    <li id="job-2"><h3><a href="https://example.com/jobs/falso">Vaga externa</a></h3></li>`);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.title, "Analista & Consultor");
  assert.equal(jobs[0]?.url, "https://www.geekhunter.com/pt/empresa/jobs/analista-1");
  assert.match(jobs[0]?.description ?? "", /Zendesk/);
});
