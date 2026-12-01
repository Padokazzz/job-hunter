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

test("separa provedor de senha desabilitado, chave bloqueada e falha de envio", async (t) => {
  process.env.FIREBASE_WEB_API_KEY = `AIza${"x".repeat(35)}`;
  const { authRequest } = await import("../src/multiuser/managed-auth.js");
  const email = "teste@example.test";
  const password = "senha de teste apenas";
  let error = { message: "OPERATION_NOT_ALLOWED", details: [] as { reason: string }[] };
  let status = 400;
  let allowSignup = false;
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (allowSignup && url.pathname.endsWith(":signUp")) return Response.json({ idToken: "token" });
    if (allowSignup && url.pathname.endsWith(":lookup")) {
      return Response.json({ users: [{ localId: "user", email, emailVerified: false }] });
    }
    return Response.json({ error }, { status });
  });

  assert.equal((await authRequest("register", email, password)).code, "FIREBASE_EMAIL_PASSWORD_DISABLED");
  status = 403;
  error = { message: "Requests from this client are blocked.", details: [{ reason: "API_KEY_HTTP_REFERRER_BLOCKED" }] };
  assert.equal((await authRequest("register", email, password)).code, "FIREBASE_API_ACCESS");
  allowSignup = true;
  status = 400;
  error = { message: "INVALID_RECIPIENT_EMAIL", details: [] };
  assert.equal((await authRequest("register", email, password)).code, "FIREBASE_EMAIL_DELIVERY");
});

test("Google resolve a conta pelo UID do Firebase e exige e-mail verificado", async (t) => {
  process.env.FIREBASE_WEB_API_KEY = `AIza${"x".repeat(35)}`;
  const { firebaseGoogleIdentity } = await import("../src/multiuser/managed-auth.js");
  let emailVerified = false;
  let needConfirmation = false;
  t.mock.method(globalThis, "fetch", async (input: URL, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (input.pathname.endsWith(":signInWithIdp")) {
      assert.equal(body.requestUri, "https://example.test");
      const credential = new URLSearchParams(body.postBody);
      assert.equal(credential.get("providerId"), "google.com");
      assert.equal(credential.get("id_token"), "google-fixture");
      return Response.json({ idToken: "firebase-fixture", needConfirmation });
    }
    assert.equal(body.idToken, "firebase-fixture");
    return Response.json({ users: [{ localId: "same-account", email: "Teste@example.test", emailVerified }] });
  });
  assert.equal(await firebaseGoogleIdentity("google-fixture", "https://example.test"), null);
  emailVerified = true;
  assert.deepEqual(await firebaseGoogleIdentity("google-fixture", "https://example.test"), {
    localId: "same-account", email: "teste@example.test",
  });
  needConfirmation = true;
  assert.equal(await firebaseGoogleIdentity("google-fixture", "https://example.test"), null);
});
