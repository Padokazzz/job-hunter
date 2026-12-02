import "../shared/env.js";
import Fastify, { type FastifyRequest, type FastifyReply } from "fastify";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import { fileURLToPath } from "node:url";
import { prisma } from "../shared/db.js";
import { checkPassword, hashPassword, hashToken, newToken, sessionLifetime } from "./auth.js";
import { collectionStatus, startCollection } from "./catalog.js";
import { authRequest, managedAuth, requestPasswordReset, resetPasswordWithCode } from "./managed-auth.js";
import { encryptResumes } from "./resume-encryption.js";
import { googleEnabled, googleRoutes } from "./google.js";
import { dashboardRoutes } from "./dashboard.js";
import { resumeRoutes } from "./resumes.js";
import { publicJobsRoutes } from "./public-jobs.js";
import { authenticationAddress, createAuthLimits } from "./auth-limits.js";

const port = Number(process.env.PORT ?? process.env.DASHBOARD_PORT ?? 3000);
const renderUrl = process.env.RENDER_EXTERNAL_URL;
const renderHost = renderUrl ? new URL(renderUrl).host : null;
// Serviços criados manualmente no Render não recebem as variáveis do Blueprint.
const defaultPublicOrigin = renderHost === "job-hunter-2zyx.onrender.com"
  ? "https://jobhunter.thecodefy.com" : renderUrl;
const origin = new URL(process.env.PUBLIC_ORIGIN ?? defaultPublicOrigin ?? `http://localhost:${port}`);
const secure = origin.protocol === "https:";
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
if ((!secure && (!loopback || origin.protocol !== "http:")) || origin.href !== origin.origin + "/") {
  throw new Error("PUBLIC_ORIGIN deve conter somente a origem HTTPS do site ou HTTP local.");
}

if (!loopback && (!managedAuth || !encryptResumes)) {
  throw new Error("O painel público exige confirmação de e-mail e criptografia de currículos.");
}

const cookie = secure ? "__Host-jobhunter" : "jobhunter";
const cookieValue = (token: string, age: number) =>
  `${cookie}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;

const app = Fastify({ bodyLimit: 4096, requestTimeout: 30_000, logger: false });
const pdfLimit = 5 * 1024 * 1024;
await app.register(multipart, { limits: { fileSize: pdfLimit, files: 1, parts: 1 } });

app.addHook("onRequest", async (req, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (secure) reply.header("Strict-Transport-Security", "max-age=31536000");
  const host = req.headers.host;
  if (req.url !== "/healthz" && host && host === renderHost && host !== origin.host &&
      (req.method === "GET" || req.method === "HEAD")) {
    // Mantém o destino na origem configurada mesmo quando o caminho começa com //.
    const path = req.url.startsWith("/") ? req.url : "/";
    return reply.header("Cache-Control", "no-store").redirect(origin.origin + path, 308);
  }
  if (req.url !== "/healthz" && host !== origin.host && !(!secure && loopback && host === `127.0.0.1:${port}`)) {
    return reply.code(421).send({ error: "Endereço inválido." });
  }
  if (!["GET", "HEAD"].includes(req.method)) {
    const requestOrigin = req.headers.origin;
    if (requestOrigin !== origin.origin && !(!secure && loopback && requestOrigin === `http://127.0.0.1:${port}` && host === `127.0.0.1:${port}`)) {
      return reply.code(403).send({ error: "Origem inválida." });
    }
  }
  if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
});

await app.register(staticFiles, {
  root: fileURLToPath(new URL("../../public/", import.meta.url)),
  serve: false,
  cacheControl: false,
});

app.setErrorHandler((error, req, reply) => {
  const failure = error as { statusCode?: number; code?: string };
  const status = failure.statusCode ?? 500;
  if (status >= 500) console.error("Falha na requisição", req.method, req.routeOptions.url, failure.code);
  const message = status === 413 ? "Arquivo ou requisição acima do limite."
    : failure.code === "INVALID_FILTERS" ? "Confira os filtros e os limites dos campos."
      : "Não foi possível concluir a operação.";
  return reply.code(status).send({ error: message });
});

function sessionKey(header?: string) {
  const token = header?.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? hashToken(token) : undefined;
}

const authLimits = createAuthLimits();
const recoveryCooldown = new Map<string, number>();
const cleanup = setInterval(() => {
  const now = Date.now();
  authLimits.cleanup(now);
  for (const [key, expires] of recoveryCooldown) if (expires <= now) recoveryCooldown.delete(key);
}, 60_000);
cleanup.unref();
let nextSessionCleanup = 0;

function allowAuthAttempt(req: FastifyRequest, reply: FastifyReply, accountKey?: string) {
  const ip = authenticationAddress(req.ip, req.headers["cf-connecting-ip"], process.env.RENDER === "true");
  const retry = authLimits.begin(ip, accountKey);
  if (!retry) return true;
  void reply.header("Retry-After", retry).code(429).send({ error: "Muitas tentativas. Tente novamente mais tarde." });
  return false;
}

function cleanupExpiredSessions(now: number) {
  if (nextSessionCleanup > now) return;
  nextSessionCleanup = now + 60 * 60_000;
  void prisma.accountSession.deleteMany({ where: { expiresAt: { lte: new Date(now) } } })
    .catch(() => console.error("Falha ao limpar sessões expiradas."));
}

async function findSession(req: FastifyRequest) {
  const tokenHash = sessionKey(req.headers.cookie);
  if (!tokenHash) return null;
  const session = await prisma.accountSession.findFirst({
    where: { tokenHash, expiresAt: { gt: new Date() } },
    select: { account: { select: { id: true, email: true } } },
  });
  return session && (!managedAuth || session.account.id.startsWith("firebase:")) ? session : null;
}

async function saveSession(req: FastifyRequest, reply: FastifyReply, accountId: string) {
  const token = newToken();
  const previous = sessionKey(req.headers.cookie);
  await prisma.$transaction(async (tx) => {
    if (previous) await tx.accountSession.deleteMany({ where: { tokenHash: previous } });
    await tx.accountSession.create({
      data: { accountId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + sessionLifetime * 1000) },
    });
  }, { timeout: 15_000 });
  cleanupExpiredSessions(Date.now());
  reply.header("Set-Cookie", cookieValue(token, sessionLifetime));
}

async function findManagedAccount(localId: string, email: string) {
  const id = `firebase:${localId}`;
  return prisma.account.upsert({ where: { id }, create: { id, email }, update: { email }, select: { id: true } });
}

app.get("/", async (req, reply) => reply.header("Cache-Control", "no-store")
  .redirect(await findSession(req) ? "/painel" : "/login"));
for (const path of ["/login", "/cadastro"]) {
  app.get(path, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (await findSession(req)) return reply.redirect("/painel");
    return reply.sendFile("multiuser/index.html");
  });
}
app.get("/recuperar-senha", async (_req, reply) => {
  if (!managedAuth) return reply.code(404).send({ error: "Recuperação por e-mail indisponível neste ambiente." });
  return reply.header("Cache-Control", "no-store").sendFile("multiuser/recovery.html");
});
app.get("/painel", async (req, reply) => {
  reply.header("Cache-Control", "no-store");
  if (!await findSession(req)) return reply.redirect("/login");
  return reply.sendFile("index.html");
});
for (const [url, file] of [
  ["/app.js", "app.js"], ["/styles.css", "styles.css"],
  ["/conta.js", "multiuser/app.js"], ["/conta.css", "multiuser/styles.css"],
  ["/recuperar-senha.js", "multiuser/recovery.js"],
  ["/job-hunter-logo.png", "job-hunter-logo.png"], ["/job-hunter-icon.png", "job-hunter-icon.png"],
  ["/job-hunter-home-180.png", "job-hunter-home-180.png"],
  ["/job-hunter-home-192.png", "job-hunter-home-192.png"],
  ["/job-hunter-home-512.png", "job-hunter-home-512.png"],
] as const) {
  app.get(url, async (_req, reply) => reply.sendFile(file));
}
app.get("/site.webmanifest", async (_req, reply) =>
  reply.type("application/manifest+json").sendFile("site.webmanifest"));
app.get("/api/auth/config", async () => ({ emailConfirmation: managedAuth, googleEnabled }));
googleRoutes(app, origin, async (req, reply, identity) => {
  const account = await findManagedAccount(identity.localId, identity.email);
  await saveSession(req, reply, account.id);
});

function normalizedEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function validPassword(password: unknown): password is string {
  return typeof password === "string" && [...password].length >= 8 &&
    Buffer.byteLength(password) <= (managedAuth ? 128 : 256);
}

if (managedAuth) {
  app.post("/api/auth/recovery", async (req, reply) => {
    const email = normalizedEmail((req.body as { email?: unknown } | undefined)?.email);
    if (!email) return reply.code(400).send({ error: "Informe um e-mail válido." });
    if (!allowAuthAttempt(req, reply)) return;
    try {
      const key = hashToken(email);
      const now = Date.now();
      if ((recoveryCooldown.get(key) ?? 0) > now || recoveryCooldown.size >= 10_000) {
        return reply.code(202).send({ ok: true });
      }
      recoveryCooldown.set(key, now + 60_000);
      const status = await requestPasswordReset(email);
      if (status === 202) return reply.code(202).send({ ok: true });
      if (status === 429) return reply.code(429).send({ error: "Aguarde antes de tentar novamente." });
      return reply.code(503).send({ error: "Não foi possível solicitar o e-mail agora. Tente novamente mais tarde." });
    } catch {
      return reply.code(503).send({ error: "Não foi possível solicitar o e-mail agora. Tente novamente mais tarde." });
    } finally {
      authLimits.finish();
    }
  });

  for (const action of ["validate", "confirm"] as const) {
    app.post(`/api/auth/recovery/${action}`, async (req, reply) => {
      const data = (req.body ?? {}) as { code?: unknown; password?: unknown; confirmation?: unknown };
      const code = typeof data.code === "string" ? data.code.trim() : "";
      if (!/^[A-Za-z0-9_-]{8,512}$/.test(code)) {
        return reply.code(400).send({ error: "Informe o código ou o link de recuperação do e-mail." });
      }
      const password = data.password;
      const confirm = action === "confirm";
      if (confirm && !validPassword(password)) {
        return reply.code(400).send({ error: "Use uma senha de pelo menos 8 caracteres e até 128 bytes." });
      }
      if (confirm && password !== data.confirmation) {
        return reply.code(400).send({ error: "As senhas precisam ser iguais." });
      }
      if (!allowAuthAttempt(req, reply)) return;
      try {
        const verified = await resetPasswordWithCode(code);
        if (verified.status === 429) return reply.code(429).send({ error: "Aguarde antes de tentar novamente." });
        if (verified.status >= 500) return reply.code(503).send({ error: "Validação temporariamente indisponível." });
        if (verified.status !== 200 || !verified.email) {
          return reply.code(400).send({ error: "Código inválido, expirado ou já usado. Solicite outro e-mail." });
        }
        if (!confirm || typeof password !== "string") return { ok: true };

        // Revoga as sessões locais antes do consumo do código. Se o banco falhar, o código continua válido para uma nova tentativa.
        await prisma.accountSession.deleteMany({
          where: { account: { email: verified.email, id: { startsWith: "firebase:" } } },
        });
        const saved = await resetPasswordWithCode(code, password);
        if (saved.status === 429) return reply.code(429).send({ error: "Aguarde antes de tentar novamente." });
        if (saved.code === "PASSWORD_REQUIREMENTS") {
          return reply.code(400).send({ error: "A senha não atende à política de segurança configurada." });
        }
        if (saved.status >= 500) return reply.code(503).send({ error: "Redefinição temporariamente indisponível." });
        if (saved.status !== 200) {
          return reply.code(400).send({ error: "Código inválido, expirado ou já usado. Solicite outro e-mail." });
        }
        return reply.header("Set-Cookie", cookieValue("", 0)).send({ ok: true });
      } catch {
        return reply.code(503).send({ error: "Validação temporariamente indisponível." });
      } finally {
        authLimits.finish();
      }
    });
  }
}

for (const action of ["login", "register", "resend"] as const) {
  app.post(`/api/auth/${action}`, async (req, reply) => {
    const body = req.body as { email?: unknown; password?: unknown; confirmation?: unknown } | undefined;
    const email = normalizedEmail(body?.email);
    const password = body?.password;
    if (!email) return reply.code(400).send({ error: "Informe um e-mail válido." });
    if (!validPassword(password)) {
      return reply.code(400).send({ error: `Use uma senha de pelo menos 8 caracteres e até ${managedAuth ? 128 : 256} bytes.` });
    }
    if (action === "register" && password !== body?.confirmation) {
      return reply.code(400).send({ error: "As senhas precisam ser iguais." });
    }
    const accountKey = action === "login" ? hashToken(email) : undefined;
    if (!allowAuthAttempt(req, reply, accountKey)) return;

    try {
      let accountId: string;
      if (managedAuth) {
        const result = await authRequest(action, email, password);
        if (result.status === 429) return reply.code(429).send({ error: "Aguarde antes de tentar novamente." });
        if (result.code === "PASSWORD_REQUIREMENTS") {
          return reply.code(400).send({ error: "A senha não atende à política de segurança configurada no Firebase." });
        }
        if (result.status >= 500) {
          return reply.code(503).send({
            error: result.code === "FIREBASE_EMAIL_DELIVERY" ? "Não foi possível enviar o e-mail agora. Tente Reenviar link com o mesmo e-mail e senha." : "Serviço de autenticação temporariamente indisponível.",
            code: result.code,
          });
        }
        if (result.status === 202) return reply.code(202).send({ email, confirmationRequired: true });
        if (result.status === 403) return reply.code(403).send({ error: "Confirme seu e-mail pelo link recebido. Se precisar, reenvie o link usando seu e-mail e senha." });
        const identity = result.user;
        if (result.status !== 200 || !identity?.emailVerified || !identity.localId) {
          return reply.code(400).send({ error: "Não foi possível concluir a operação. Confira o e-mail e a senha." });
        }
        try {
          const account = await findManagedAccount(identity.localId, email);
          accountId = account.id;
        } catch (error) {
          if ((error as { code?: string }).code === "P2002") {
            return reply.code(409).send({ error: "Este e-mail está associado a outra conta. Contate o suporte." });
          }
          throw error;
        }
      } else if (action === "resend") {
        return reply.code(404).send({ error: "Confirmação por e-mail indisponível neste ambiente." });
      } else if (action === "register") {
        const passwordHash = await hashPassword(String(password));
        try {
          const account = await prisma.account.create({ data: { email, passwordHash }, select: { id: true } });
          accountId = account.id;
        } catch (error) {
          if ((error as { code?: string }).code === "P2002") {
            return reply.code(409).send({ error: "Não foi possível criar a conta. Tente entrar com suas credenciais." });
          }
          throw error;
        }
      } else {
        const account = await prisma.account.findUnique({ where: { email } });
        if (!(await checkPassword(String(password), account?.passwordHash ?? undefined)) || !account) {
          return reply.code(401).send({ error: "Credenciais inválidas." });
        }
        accountId = account.id;
      }

      await saveSession(req, reply, accountId);
      if (accountKey) authLimits.acceptLogin(accountKey);
      return reply.send({ email });
    } finally {
      authLimits.finish();
    }
  });
}

await app.register(async (privateApi) => {
  privateApi.decorateRequest("accountId", "");
  privateApi.decorateRequest("accountEmail", "");
  privateApi.addHook("onRequest", async (req, reply) => {
    const session = await findSession(req);
    if (!session) return reply.code(401).send({ error: "Entre na sua conta." });
    req.accountId = session.account.id;
    req.accountEmail = session.account.email;
  });

  privateApi.get("/me", async (req) => ({ email: req.accountEmail }));
  privateApi.post("/auth/logout", async (req, reply) => {
    await prisma.accountSession.deleteMany({ where: { tokenHash: sessionKey(req.headers.cookie), accountId: req.accountId } });
    return reply.header("Set-Cookie", cookieValue("", 0)).send({ ok: true });
  });

  resumeRoutes(privateApi);
  dashboardRoutes(privateApi);

  privateApi.get("/jobs/collection", async (req) => collectionStatus(req.accountId));
  privateApi.post("/jobs/collection", async (req, reply) => {
    const { state, completion } = await startCollection(req.accountId);
    return reply.code(completion || state.status === "RUNNING" ? 202 : 200).send(state);
  });

  privateApi.post("/jobs/collection/resume", async (req, reply) => {
    const { state, completion } = await startCollection(req.accountId, true);
    return reply.code(completion || state.status === "RUNNING" ? 202 : 200).send(state);
  });

}, { prefix: "/api" });

declare module "fastify" {
  interface FastifyRequest {
    accountId: string;
    accountEmail: string;
  }
}

publicJobsRoutes(app);

app.get("/healthz", async () => ({ ok: true }));

try {
  await prisma.$queryRaw`SELECT "status" FROM "CatalogApplication" LIMIT 0`;
  await app.listen({ port, host: process.env.DASHBOARD_HOST ?? "127.0.0.1" });
  console.log(`Job Hunter disponível em ${origin.origin}`);
} catch (error) {
  console.error("Falha ao iniciar painel", error);
  await prisma.$disconnect();
  process.exitCode = 1;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearInterval(cleanup);
    await app.close();
    await prisma.$disconnect();
  });
}
