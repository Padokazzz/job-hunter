import { Worker } from "node:worker_threads";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../shared/db.js";
import { parseResumeText } from "../shared/resume-parser.js";
import { startCollection } from "./catalog.js";
import { encryptResumes, seal, unseal } from "./resume-encryption.js";

type StoredResume = { name: string; encrypted: boolean; text: string };
const metadata = { name: true, text: true, encrypted: true } as const;
const activeId = "active";
const maxHistory = 10;
let inFlight = 0;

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

function profile(accountId: string, resume: StoredResume) {
  const decode = (value: string, field: string) =>
    resume.encrypted ? unseal(Buffer.from(value, "base64"), `${accountId}:${field}`).toString() : value;
  return { originalName: decode(resume.name, "name"), ...parseResumeText(decode(resume.text, "text")) };
}

export async function activeProfile(accountId: string) {
  const resume = await prisma.accountResume.findUnique({ where: { accountId }, select: metadata });
  return resume ? profile(accountId, resume) : null;
}

async function lockAccount(tx: Prisma.TransactionClient, accountId: string) {
  await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${accountId} FOR UPDATE`;
}

async function archiveActive(tx: Prisma.TransactionClient, accountId: string) {
  const active = await tx.accountResume.findUnique({ where: { accountId } });
  if (!active) return;
  const { updatedAt, ...stored } = active;
  await tx.accountResumeVersion.create({ data: { ...stored, savedAt: updatedAt } });
}

async function activate(tx: Prisma.TransactionClient, accountId: string, id?: string) {
  const selected = await tx.accountResumeVersion.findFirst({
    where: { accountId, id }, orderBy: [{ savedAt: "desc" }, { id: "desc" }],
  });
  if (!selected) return false;
  if (id) await archiveActive(tx, accountId);
  await tx.accountResumeVersion.delete({ where: { id: selected.id, accountId } });
  const { id: _, savedAt, ...stored } = selected;
  await tx.accountResume.upsert({
    where: { accountId }, create: { ...stored, updatedAt: savedAt }, update: { ...stored, updatedAt: savedAt },
  });
  return true;
}

export function resumeRoutes(app: FastifyInstance) {
  app.get("/resume", async (req) => {
    const accountId = req.accountId;
    const [active, archived] = await Promise.all([
      prisma.accountResume.findUnique({ where: { accountId }, select: { ...metadata, updatedAt: true } }),
      prisma.accountResumeVersion.findMany({
        where: { accountId }, select: { ...metadata, id: true, savedAt: true },
        orderBy: [{ savedAt: "desc" }, { id: "desc" }], take: maxHistory,
      }),
    ]);
    const describe = (resume: StoredResume, id: string, createdAt: Date, isActive: boolean) => {
      const { textContent: _, ...data } = profile(accountId, resume);
      return { id, createdAt, isActive, ...data };
    };
    const current = active ? describe(active, activeId, active.updatedAt, true) : null;
    const history = archived.map((resume) => describe(resume, resume.id, resume.savedAt, false));
    return { active: current, history: current ? [current, ...history] : history };
  });

  app.route({
    method: ["POST", "PUT"], url: "/resume/upload", handler: async (req, reply) => {
      if (!req.isMultipart()) return reply.code(415).send({ error: "Envie um arquivo PDF." });
      if (inFlight >= 2) return reply.code(429).send({ error: "Processamento ocupado. Tente novamente em instantes." });
      inFlight++;
      try {
        const file = await req.file();
        if (!file) return reply.code(400).send({ error: "Selecione um arquivo PDF." });
        const pdf = await file.toBuffer();
        if (pdf.subarray(0, 5).toString() !== "%PDF-") return reply.code(422).send({ error: "O arquivo deve ser um PDF válido." });
        const text = (await extractPdf(pdf).catch(() => "")).replace(/\0/g, "").trim();
        if (!/\p{L}{3}/u.test(text)) return reply.code(422).send({ error: "Envie um PDF com texto selecionável." });
        const name = file.filename.split(/[\\/]/).pop()?.replace(/[\p{C}]/gu, "").slice(0, 180) || "curriculo.pdf";
        const accountId = req.accountId;
        const stored = {
          name: encryptResumes ? seal(Buffer.from(name), `${accountId}:name`).toString("base64") : name,
          pdf: seal(pdf, `${accountId}:pdf`),
          text: encryptResumes ? seal(Buffer.from(text), `${accountId}:text`).toString("base64") : text,
          encrypted: encryptResumes,
        };
        await prisma.$transaction(async (tx) => {
          await lockAccount(tx, accountId);
          await archiveActive(tx, accountId);
          await tx.accountResume.upsert({ where: { accountId }, create: { accountId, ...stored }, update: stored });
          const excess = await tx.accountResumeVersion.findMany({
            where: { accountId }, select: { id: true }, orderBy: [{ savedAt: "desc" }, { id: "desc" }], skip: maxHistory,
          });
          if (excess.length) await tx.accountResumeVersion.deleteMany({ where: { accountId, id: { in: excess.map(({ id }) => id) } } });
        }, { timeout: 15_000 });
        const collection = await startCollection(accountId).then(({ state }) => state).catch(() => ({ status: "FAILED" }));
        return { ok: true, collection };
      } finally {
        inFlight--;
      }
    },
  });

  app.get<{ Querystring: { id?: string } }>("/resume/export", async (req, reply) => {
    const accountId = req.accountId;
    const id = req.query.id || activeId;
    const select = { pdf: true, encrypted: true } as const;
    const resume = id === activeId
      ? await prisma.accountResume.findUnique({ where: { accountId }, select })
      : await prisma.accountResumeVersion.findFirst({ where: { id, accountId }, select });
    if (!resume) return reply.code(404).send({ error: "Currículo não encontrado." });
    const pdf = resume.encrypted ? unseal(Buffer.from(resume.pdf), `${accountId}:pdf`) : Buffer.from(resume.pdf);
    return reply.type("application/pdf").header("Content-Disposition", 'attachment; filename="curriculo.pdf"').send(pdf);
  });

  app.post<{ Params: { id: string } }>("/resume/:id/activate", async (req, reply) => {
    const changed = await prisma.$transaction(async (tx) => {
      await lockAccount(tx, req.accountId);
      return activate(tx, req.accountId, req.params.id);
    }, { timeout: 15_000 });
    if (!changed) return reply.code(404).send({ error: "Currículo não encontrado." });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/resume/:id", async (req, reply) => {
    const { accountId } = req;
    const changed = await prisma.$transaction(async (tx) => {
      await lockAccount(tx, accountId);
      if (req.params.id !== activeId) {
        return (await tx.accountResumeVersion.deleteMany({ where: { accountId, id: req.params.id } })).count;
      }
      const removed = await tx.accountResume.deleteMany({ where: { accountId } });
      if (removed.count) await activate(tx, accountId);
      return removed.count;
    }, { timeout: 15_000 });
    if (!changed) return reply.code(404).send({ error: "Currículo não encontrado." });
    return { ok: true };
  });
}
