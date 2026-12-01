import "../shared/env.js";
import { prisma } from "../shared/db.js";
import { startCollection } from "./catalog.js";

try {
  const { state, completion } = await startCollection();
  if (!completion) console.log(`[catálogo] Nenhuma nova coleta iniciada. Estado: ${state.status}.`);
  else if (await completion === "FAILED") process.exitCode = 1;
} catch {
  console.error("[catálogo] Falha ao iniciar a coleta.");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
