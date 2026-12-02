import assert from "node:assert/strict";
import test from "node:test";
import { collectIndeedScraper } from "../src/sources/indeed-scraper.js";
import { IndeedPendingError } from "../src/sources/indeed-scraper.js";

test("Indeed limita a descoberta por palavra-chave, baixa o snapshot e reconhece vagas encerradas", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(url.origin, "https://api.brightdata.com");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-token");
    paths.push(url.pathname);
    if (url.pathname.endsWith("/trigger")) {
      assert.equal(options.method, "POST");
      assert.equal(url.searchParams.get("limit_per_input"), "10");
      assert.equal(url.searchParams.get("limit_multiple_results"), "80");
      const inputs = JSON.parse(String(options.body));
      assert.equal(inputs.length, 8);
      assert.ok(inputs.every((input: { country: string }) => input.country === "BR"));
      return Response.json({ snapshot_id: "sd_fixture" });
    }
    if (url.pathname.endsWith("/progress/sd_fixture")) return Response.json({ status: "ready" });
    return Response.json([
      { url: "https://br.indeed.com/viewjob?jk=abc", country: "BR",
        job_title: "Analista Financeiro", description_text: "Planejamento", is_expired: true },
      { url: "https://example.com/viewjob?jk=abc", country: "BR", job_title: "Externa" },
    ]);
  });
  const jobs = await collectIndeedScraper("fixture-token", AbortSignal.timeout(5000));
  assert.deepEqual(paths, ["/datasets/v3/trigger", "/datasets/v3/progress/sd_fixture", "/datasets/v3/snapshot/sd_fixture"]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.title, "Analista Financeiro");
  assert.ok(jobs[0]?.expiresAt && +jobs[0].expiresAt <= Date.now());
});

test("Indeed retoma um snapshot salvo sem disparar nova busca", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(options.method, undefined);
    paths.push(url.pathname);
    return Response.json(url.pathname.includes("/progress/") ? { status: "ready" } : []);
  });
  await collectIndeedScraper("fixture-token", AbortSignal.timeout(5000), { snapshotId: "sd_saved" });
  assert.deepEqual(paths, ["/datasets/v3/progress/sd_saved", "/datasets/v3/snapshot/sd_saved"]);
});

test("Indeed salva o snapshot antes de sinalizar que a busca ainda está pendente", async (t) => {
  const controller = new AbortController();
  let saved: string | undefined;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname.endsWith("/trigger")) return Response.json({ snapshot_id: "sd_pending" });
    assert.equal(saved, "sd_pending");
    controller.abort();
    throw controller.signal.reason;
  });
  await assert.rejects(collectIndeedScraper("fixture-token", controller.signal, {
    save: async (id) => { saved = id; },
  }), IndeedPendingError);
});
