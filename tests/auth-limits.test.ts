import assert from "node:assert/strict";
import test from "node:test";
import { authenticationAddress, createAuthLimits } from "../src/multiuser/auth-limits.js";

test("bloqueia a sexta tentativa na mesma conta mesmo de outros IPs", () => {
  const limits = createAuthLimits();
  const now = 1000;
  for (let i = 0; i < 5; i++) {
    assert.equal(limits.begin(`192.0.2.${i + 1}`, "conta-normalizada", now), 0);
    limits.finish();
  }
  assert.equal(limits.begin("192.0.2.10", "conta-normalizada", now), 900);
  assert.equal(limits.begin("192.0.2.10", "outra-conta", now), 0);
  limits.finish();
  assert.equal(limits.begin("192.0.2.10", "conta-normalizada", now + 900_000), 0);
  limits.finish();
});

test("limita tentativas por IP e concorrência geral", () => {
  const limits = createAuthLimits();
  for (let i = 0; i < 4; i++) assert.equal(limits.begin("192.0.2.1", undefined, 1000), 0);
  assert.equal(limits.begin("192.0.2.2", undefined, 1000), 15);
  for (let i = 0; i < 4; i++) limits.finish();
  for (let i = 4; i < 20; i++) {
    assert.equal(limits.begin("192.0.2.1", undefined, 1000), 0);
    limits.finish();
  }
  assert.equal(limits.begin("192.0.2.1", undefined, 1000), 900);
  assert.equal(authenticationAddress("192.0.2.1", "203.0.113.10", false), "192.0.2.1");
  assert.equal(authenticationAddress("192.0.2.1", "203.0.113.10", true), "203.0.113.10");
  assert.equal(authenticationAddress("192.0.2.1", "203.0.113.10, 203.0.113.11", true), "192.0.2.1");
});
