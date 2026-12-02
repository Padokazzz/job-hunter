import assert from "node:assert/strict";
import test from "node:test";
import { IndeedSource } from "../src/sources/indeed.js";

test("Indeed lê web_fetch pelo protocolo MCP e usa a busca pública quando a página não traz vagas", async (t) => {
  const previous = process.env.BRIGHTDATA_API_TOKEN;
  process.env.BRIGHTDATA_API_TOKEN = "fixture-token";
  t.after(() => {
    if (previous === undefined) delete process.env.BRIGHTDATA_API_TOKEN;
    else process.env.BRIGHTDATA_API_TOKEN = previous;
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(url.hostname, "mcp.brightdata.com");
    assert.equal(url.searchParams.get("token"), "fixture-token");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(String(options.body));
    if (body.method === "initialize") {
      return Response.json({ id: body.id, result: { protocolVersion: "2025-03-26" } }, { headers: { "mcp-session-id": "fixture" } });
    }
    const headers = new Headers(options.headers);
    assert.equal(headers.get("mcp-session-id"), "fixture");
    assert.equal(headers.get("mcp-protocol-version"), "2025-03-26");
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });

    calls.push(body.params.name);
    if (body.params.name === "web_fetch") {
      assert.equal(body.params.arguments.format, "markdown");
      if (new URL(body.params.arguments.url).searchParams.get("q") === "finance") {
        const payload = { id: body.id, result: { content: [{ type: "text",
          text: JSON.stringify({ content: "[Financial analyst](https://www.indeed.com/viewjob?jk=1234&from=search)" }) }] } };
        return new Response(`event: message\ndata: {"method":"notifications/message"}\n\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return Response.json({ id: body.id, result: { structuredContent: { content: "Nenhum cartão." } } });
    }
    assert.equal(body.params.name, "search_engine");
    return Response.json({ id: body.id, result: { structuredContent: { organic: [
      { title: "Customer Support - Indeed.com", link: "https://www.indeed.com/viewjob?jk=abcd", description: "Atendimento" },
      { title: "Externa", link: "https://example.com/viewjob?jk=zzzz" },
    ] } } });
  });
  const jobs = await new IndeedSource().collect({ strict: true, terms: ["finance", "support"] });
  assert.deepEqual(calls, ["web_fetch", "web_fetch", "search_engine"]);
  assert.deepEqual(jobs.map((job) => job.title), ["Financial analyst", "Customer Support"]);
});

test("Indeed aponta token ou permissão recusada sem registrar a resposta do provedor", async (t) => {
  const previous = process.env.BRIGHTDATA_API_TOKEN;
  process.env.BRIGHTDATA_API_TOKEN = "fixture-token";
  t.after(() => {
    if (previous === undefined) delete process.env.BRIGHTDATA_API_TOKEN;
    else process.env.BRIGHTDATA_API_TOKEN = previous;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("mensagem do provedor", { status: 403 }));
  await assert.rejects(new IndeedSource().collect({ strict: true, terms: ["finance", "tech"] }), /recusou o token ou a permissão/);
  assert.equal(fetch.mock.callCount(), 1);
});
