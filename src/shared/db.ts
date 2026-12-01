import { PrismaClient } from "@prisma/client";
import { logger } from "./logger.js";

// Guard de seguranca (Fase 2, regra critica):
// - Nunca opera em Postgres sem confirmacao explicita de que e o
//   NOVO projeto exclusivo do Job Hunter.
// - SQLite e o fallback permitido durante a transicao.
export function assertSafeDatabase(): void {
  const url = process.env.DATABASE_URL ?? "";
  const isPostgres = url.startsWith("postgresql://") || url.startsWith("postgres://");

  if (isPostgres) {
    if (process.env.JOBHUNTER_DB_CONFIRMED !== "1") {
      throw new Error(
        "DATABASE_URL aponta para PostgreSQL, mas JOBHUNTER_DB_CONFIRMED!=1. " +
          "Confirme que este e o NOVO projeto Supabase exclusivo do Job Hunter antes de prosseguir.",
      );
    }
    logger.warn(
      "SEGURANCA: usando PostgreSQL. Confirme que este projeto e EXCLUSIVO do Job Hunter " +
        "antes de operar nesse banco.",
    );
  } else {
    logger.info("Usando SQLite como fallback (transicao). Aponte DATABASE_URL para o PostgreSQL dedicado para producao.");
  }
}

assertSafeDatabase();

export const prisma = new PrismaClient();
