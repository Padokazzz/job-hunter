import "../shared/env.js";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import { fileURLToPath } from "node:url";
import { prisma } from "../shared/db.js";
import { Worker } from "node:worker_threads";
import { checkPassword, hashPassword, hashToken, newToken, sessionLifetime } from "./auth.js";
import { rankCatalog } from "./match.js";
import { collectionStatus, startCollection } from "./catalog.js";
import { authRequest, managedAuth } from "./managed-auth.js";
import { encryptResumes, seal, unseal } from "./resume-encryption.js";

const port = Number(process.env.PORT ?? process.env.DASHBOARD_PORT ?? 3000);
const origin = new URL(process.env.PUBLIC_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`);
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

function extractPdf(pdf: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./pdf-worker.mjs", import.meta.url), {
      execArgv: [], workerData: pdf, resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    const timeout = setTimeout(() => {
      reject(new Error("Tempo limite de processamento."));
      void worker.terminate();
    }, 8000);
    worker.once("message", (value: string) => {
      clearTimeout(timeout);
      resolve(value);
    });
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error("Processamento encerrado."));
    });
  });
}

const app = Fastify({ bodyLimit: 4096, requestTimeout: 30_000, logger: false });
const pdfLimit = 5 * 1024 * 1024;
await app.register(multipart, { limits: { fileSize: pdfLimit, files: 1, parts: 1 } });

app.addHook("onRequest", async (req, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (secure) reply.header("Strict-Transport-Security", "max-age=31536000");
  const host = req.headers.host;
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
  root: fileURLToPath(new URL("../../public/multiuser/", import.meta.url)),
  cacheControl: false,
});

app.setErrorHandler((error, req, reply) => {
  const failure = error as { statusCode?: number; code?: string };
  const status = failure.statusCode ?? 500;
  if (status >= 500) console.error("Falha na requisição", req.method, req.routeOptions.url, failure.code);
  return reply.code(status).send({ error: status === 413 ? "Arquivo ou requisição acima do limite." : "Não foi possível concluir a operação." });
});

function sessionKey(header?: string) {
  const token = header?.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? hashToken(token) : undefined;
}

const attempts = new Map<string, { count: number; expires: number }>();
let authInFlight = 0;
let pdfInFlight = 0;
let rankingInFlight = 0;
const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of attempts) if (entry.expires <= now) attempts.delete(ip);
  prisma.accountSession.deleteMany({ where: { expiresAt: { lte: new Date() } } })
    .catch(() => console.error("Falha ao limpar sessões expiradas."));
}, 60_000);
cleanup.unref();

app.get("/api/auth/config", async () => ({ emailConfirmation: managedAuth }));

for (const action of ["login", "register", "verify", "resend"] as const) {
  app.post(`/api/auth/${action}`, async (req, reply) => {
    const body = req.body as { email?: unknown; password?: unknown; code?: unknown } | undefined;
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body?.password;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return reply.code(400).send({ error: "Informe um e-mail válido." });
    }
    if (action === "verify" && !/^\d{6,10}$/.test(code)) {
      return reply.code(400).send({ error: "Informe o código recebido por e-mail." });
    }
    if ((action === "register" || action === "login") &&
      (typeof password !== "string" || password.length < 15 || Buffer.byteLength(password) > (managedAuth ? 72 : 256))) {
      return reply.code(400).send({ error: `Use uma senha de pelo menos 15 caracteres e até ${managedAuth ? 72 : 256} bytes.` });
    }
    const now = Date.now();
    const prior = attempts.get(req.ip);
    const entry = prior && prior.expires > now ? prior : { count: 0, expires: now + 15 * 60_000 };
    if (entry.count >= 20 || authInFlight >= 4 || (!prior && attempts.size >= 10_000)) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente novamente mais tarde." });
    }
    entry.count++;
    attempts.set(req.ip, entry);

    authInFlight++;
    try {
      let accountId: string;
      if (managedAuth) {
        const result = await authRequest(action, email, action === "verify" ? code : String(password ?? ""));
        if (result.status === 429) return reply.code(429).send({ error: "Aguarde antes de tentar novamente." });
        if (result.status >= 500) return reply.code(503).send({ error: "Serviço de autenticação temporariamente indisponível." });
        if (action === "register" || action === "resend") {
          if (!result.ok || result.access_token) {
            return reply.code(400).send({ error: "Não foi possível enviar o código. Confira os dados e tente novamente." });
          }
          return reply.code(202).send({ email, confirmationRequired: true });
        }

        const identity = result.user;
        if (!result.ok || !identity?.id || identity.email?.toLowerCase() !== email || !identity.email_confirmed_at) {
          return reply.code(400).send({ error: action === "verify" ? "Código inválido ou expirado." : "Credenciais inválidas ou e-mail ainda não confirmado." });
        }
        if (action === "verify") {
          try {
            await prisma.account.upsert({
              where: { id: identity.id }, create: { id: identity.id, email }, update: {},
            });
          } catch (error) {
            if ((error as { code?: string }).code === "P2002") {
              return reply.code(409).send({ error: "Este e-mail já está associado a uma conta local. Contate o suporte." });
            }
            throw error;
          }
        }
        const account = await prisma.account.findUnique({ where: { id: identity.id }, select: { id: true, email: true } });
        if (!account || account.email !== email) return reply.code(400).send({ error: "Confirme o e-mail com o código antes de entrar." });
        accountId = account.id;
      } else if (action === "verify" || action === "resend") {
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

      const token = newToken();
      const previous = sessionKey(req.headers.cookie);
      await prisma.$transaction(async (tx) => {
        if (previous) await tx.accountSession.deleteMany({ where: { tokenHash: previous } });
        await tx.accountSession.create({
          data: { accountId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + sessionLifetime * 1000) },
        });
      });
      return reply.header("Set-Cookie", cookieValue(token, sessionLifetime)).send({ email });
    } finally {
      authInFlight--;
    }
  });
}

await app.register(async (privateApi) => {
  privateApi.decorateRequest("accountId", "");
  privateApi.decorateRequest("accountEmail", "");
  privateApi.addHook("onRequest", async (req, reply) => {
    const tokenHash = sessionKey(req.headers.cookie);
    const session = tokenHash && await prisma.accountSession.findFirst({
      where: { tokenHash, expiresAt: { gt: new Date() } },
      select: { account: { select: { id: true, email: true, passwordHash: true } } },
    });
    if (!session || (managedAuth && session.account.passwordHash !== null)) return reply.code(401).send({ error: "Entre na sua conta." });
    req.accountId = session.account.id;
    req.accountEmail = session.account.email;
  });

  privateApi.get("/me", async (req) => ({ email: req.accountEmail }));
  privateApi.post("/auth/logout", async (req, reply) => {
    await prisma.accountSession.deleteMany({ where: { tokenHash: sessionKey(req.headers.cookie), accountId: req.accountId } });
    return reply.header("Set-Cookie", cookieValue("", 0)).send({ ok: true });
  });

  privateApi.get("/resume", async (req) => {
    const resume = await prisma.accountResume.findUnique({
      where: { accountId: req.accountId }, select: { name: true, updatedAt: true, encrypted: true },
    });
    if (!resume) return { resume: null };
    const name = resume.encrypted
      ? unseal(Buffer.from(resume.name, "base64"), `${req.accountId}:name`).toString()
      : resume.name;
    return { resume: { name, updatedAt: resume.updatedAt } };
  });

  privateApi.put("/resume", async (req, reply) => {
    if (!req.isMultipart()) return reply.code(415).send({ error: "Envie um arquivo PDF." });
    if (pdfInFlight >= 2) return reply.code(429).send({ error: "Processamento ocupado. Tente novamente em instantes." });
    pdfInFlight++;
    try {
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: "Selecione um arquivo PDF." });
      const pdf = await file.toBuffer();
      if (pdf.subarray(0, 5).toString() !== "%PDF-") return reply.code(422).send({ error: "O arquivo deve ser um PDF válido." });
      const extracted = await extractPdf(pdf).catch(() => "");
      const text = extracted.replace(/\0/g, "").trim();
      if (!text || !/\p{L}{3}/u.test(text)) return reply.code(422).send({ error: "Envie um PDF com texto selecionável." });
      const name = file.filename.split(/[\\/]/).pop()?.replace(/[\p{C}]/gu, "").slice(0, 180) || "curriculo.pdf";
      const accountId = req.accountId;
      const stored = {
        name: encryptResumes ? seal(Buffer.from(name), `${accountId}:name`).toString("base64") : name,
        pdf: seal(pdf, `${accountId}:pdf`),
        text: encryptResumes ? seal(Buffer.from(text), `${accountId}:text`).toString("base64") : text,
        encrypted: encryptResumes,
      };
      const resume = await prisma.accountResume.upsert({
        where: { accountId }, create: { accountId, ...stored }, update: stored,
        select: { updatedAt: true },
      });
      // O currículo já está salvo. Uma falha na fonte de vagas não invalida o upload.
      const collection = await startCollection().then(({ state }) => state).catch(() => {
        console.error("Falha ao iniciar coleta após salvar currículo.");
        return { status: "FAILED", retryAfter: null };
      });
      return { resume: { ...resume, name }, collection };
    } finally {
      pdfInFlight--;
    }
  });

  privateApi.get("/resume/export", async (req, reply) => {
    const resume = await prisma.accountResume.findUnique({ where: { accountId: req.accountId }, select: { pdf: true, encrypted: true } });
    if (!resume) return reply.code(404).send({ error: "Envie um currículo primeiro." });
    const pdf = resume.encrypted ? unseal(Buffer.from(resume.pdf), `${req.accountId}:pdf`) : Buffer.from(resume.pdf);
    return reply.type("application/pdf").header("Content-Disposition", 'attachment; filename="curriculo.pdf"').send(pdf);
  });

  privateApi.delete("/resume", async (req) => {
    await prisma.accountResume.deleteMany({ where: { accountId: req.accountId } });
    return { ok: true };
  });

  privateApi.get("/jobs/collection", async () => collectionStatus());
  privateApi.post("/jobs/collection", async (_req, reply) => {
    const { state, completion } = await startCollection();
    return reply.code(completion || state.status === "RUNNING" ? 202 : 200).send(state);
  });

  privateApi.get("/jobs", async (req, reply) => {
    if (rankingInFlight >= 4) return reply.code(429).send({ error: "Busca ocupada. Tente novamente em instantes." });
    rankingInFlight++;
    try {
      const resume = await prisma.accountResume.findUnique({ where: { accountId: req.accountId }, select: { text: true, encrypted: true } });
      if (!resume) return { jobs: [], catalogSize: 0 };
      const jobs = await prisma.catalogJob.findMany({
        where: { lastSeenAt: { gte: new Date(Date.now() - 7 * 86400_000) } },
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }], take: 1500,
      });
      const text = resume.encrypted ? unseal(Buffer.from(resume.text, "base64"), `${req.accountId}:text`).toString() : resume.text;
      return { jobs: rankCatalog(text, jobs), catalogSize: jobs.length };
    } finally {
      rankingInFlight--;
    }
  });
}, { prefix: "/api" });

declare module "fastify" {
  interface FastifyRequest {
    accountId: string;
    accountEmail: string;
  }
}

app.get("/healthz", async () => {
  await prisma.$queryRaw`SELECT 1 FROM "Account" LIMIT 0`;
  return { ok: true };
});

try {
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
