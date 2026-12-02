import type { FastifyInstance } from "fastify";
import { prisma } from "../shared/db.js";
import { catalogRecentSince } from "./catalog.js";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export function publicJobsRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { page?: string } }>("/vagas/remotive", async (req, reply) => {
    const page = Number(req.query.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 30) return reply.code(404).send("Página não encontrada.");
    const pageSize = 30;
    const now = new Date();
    const jobs = await prisma.catalogJob.findMany({
      where: {
        source: "remotive", lastSeenAt: { gte: catalogRecentSince(now) }, closedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { title: true, company: true, location: true, url: true, description: true },
      orderBy: [{ lastSeenAt: "desc" }, { title: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize + 1,
    });
    const items = jobs.slice(0, pageSize).flatMap((job) => {
      if (!URL.canParse(job.url)) return [];
      const url = new URL(job.url);
      if (url.protocol !== "https:" || url.hostname !== "remotive.com" || url.username || url.password) return [];
      return [`<article class="panel"><h2><a href="${escapeHtml(url.href)}" rel="noopener noreferrer">${escapeHtml(job.title)}</a></h2>
        <p>${escapeHtml([job.company, job.location, "Remotive"].filter(Boolean).join(" · "))}</p>
        <details><summary>Descrição</summary><p>${escapeHtml(job.description)}</p></details></article>`];
    });
    const nav = [
      page > 1 ? `<a href="?page=${page - 1}">Anterior</a>` : "",
      jobs.length > pageSize && page < 30 ? `<a href="?page=${page + 1}">Próxima</a>` : "",
    ].filter(Boolean).join(" · ");
    return reply.type("text/html; charset=utf-8").header("Cache-Control", "public, max-age=60").send(`<!doctype html>
      <html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Vagas da Remotive · Job Hunter</title><link rel="icon" type="image/png" sizes="32x32" href="/job-hunter-icon.png"><link rel="apple-touch-icon" sizes="180x180" href="/job-hunter-home-180.png"><link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/styles.css"></head>
      <body><main class="public-jobs"><h1>Vagas da Remotive</h1><p>Fonte: <a href="https://remotive.com/remote-jobs">Remotive</a></p>
      ${items.length ? items.join("") : "<p>Nenhuma vaga disponível no momento.</p>"}
      ${nav ? `<nav aria-label="Páginas">${nav}</nav>` : ""}</main></body></html>`);
  });
}
