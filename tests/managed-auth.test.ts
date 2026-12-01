import assert from "node:assert/strict";
import test from "node:test";

test("envia o link de verificação e identifica apenas e-mails confirmados como aptos para login", async (t) => {
  process.env.FIREBASE_WEB_API_KEY = `AIza${"x".repeat(35)}`;
  const { authRequest } = await import("../src/multiuser/managed-auth.js");
  const email = "teste@example.test";
  let emailVerified = false;
  let deliveryCount = 0;

  t.mock.method(globalThis, "fetch", async (input: URL, options: RequestInit) => {
    assert.equal(input.hostname, "identitytoolkit.googleapis.com");
    const body = JSON.parse(String(options.body));
    switch (input.pathname) {
      case "/v1/accounts:signUp":
      case "/v1/accounts:signInWithPassword":
        assert.equal(body.email, email);
        return Response.json({ idToken: "firebase-token" });
      case "/v1/accounts:lookup":
        assert.equal(body.idToken, "firebase-token");
        return Response.json({ users: [{ localId: "test-user", email, emailVerified }] });
      case "/v1/accounts:sendOobCode":
        assert.deepEqual(body, { requestType: "VERIFY_EMAIL", idToken: "firebase-token" });
        deliveryCount++;
        return Response.json({ email });
      default:
        throw new Error("Endpoint inesperado.");
    }
  });

  const password = "senha de teste apenas";
  assert.equal((await authRequest("register", email, password)).status, 202);
  assert.equal((await authRequest("login", email, password)).status, 403);
  assert.equal((await authRequest("resend", email, password)).status, 202);
  assert.equal(deliveryCount, 2);
  emailVerified = true;
  const confirmed = await authRequest("login", email, password);
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.user?.localId, "test-user");
});
