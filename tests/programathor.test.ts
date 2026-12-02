import assert from "node:assert/strict";
import test from "node:test";
import { ProgramathorSource, searchProgramathorIndex } from "../src/sources/programathor.js";

test("recupera falha transitória e conserva vagas quando uma página posterior falha", async (t) => {
  let firstAttempts = 0;
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    requested.push(path);
    if (path === "/jobs") {
      firstAttempts++;
      return firstAttempts === 1 ? new Response(null, { status: 503 })
        : new Response("<a class='vacancy' href='/jobs/123-desenvolvedor'><h3>Desenvolvedor &#99999999;</h3></a>");
    }
    return new Response(null, { status: 403 });
  });
  const jobs = await new ProgramathorSource().collect({ strict: true });
  assert.deepEqual(requested, ["/jobs", "/jobs", "/jobs/page/2"]);
  assert.equal(jobs[0]?.title, "Desenvolvedor");
  assert.equal(jobs.length, 1);
});

test("não repete uma recusa e devolve o motivo sem o corpo da origem", async (t) => {
  const mocked = t.mock.method(globalThis, "fetch", async () => new Response("detalhes da origem", { status: 403 }));
  await assert.rejects(new ProgramathorSource().collect({ strict: true }), /recusou o acesso.*HTTP 403/);
  assert.equal(mocked.mock.callCount(), 1);
});

test("identifica um desafio confirmado pela resposta da Cloudflare", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, {
    status: 403,
    headers: { server: "cloudflare", "cf-ray": "a63a53523c5ac71f-GRU", "cf-mitigated": "challenge" },
  }));
  await assert.rejects(new ProgramathorSource().collect({ strict: true }), /Cloudflare.*verificação.*HTTP 403/);
});

test("busca apenas no índice e conserva somente links diretos de vagas do Programathor", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, "https://mcp.brightdata.com");
    const request = JSON.parse(String(init.body));
    if (request.method === "initialize") {
      return Response.json({ id: request.id, result: { protocolVersion: "2025-03-26" } });
    }
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.equal(request.params.name, "search_engine");
    assert.match(request.params.arguments.query, /^site:programathor\.com\.br\/jobs\//);
    return Response.json({ id: request.id, result: { structuredContent: { organic: [
      { link: "https://programathor.com.br/jobs/123-dev", title: "Dev" },
      { link: "https://programathor.com.br/jobs/123-dev?ref=xyz", title: "Dev" },
      { link: "https://programathor.com.br/jobs/page/2", title: "Busca" },
      { link: "https://example.org/jobs/123-dev", title: "Externa" },
    ] } } });
  });
  assert.deepEqual(await searchProgramathorIndex("fixture-token", AbortSignal.timeout(5000)),
    [{ url: "https://programathor.com.br/jobs/123-dev", title: "Dev" }]);
});
