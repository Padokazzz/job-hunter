import type { RawJob } from "../jobs/normalize.js";

// Contrato de uma fonte de vagas. A fonte SO de coleta (source -> raw -> Job).
// Nunca faz scoring nem candidatura (doc Fase 2).
export interface CollectionOptions {
  signal?: AbortSignal;
  strict?: boolean;
  terms?: readonly string[];
}

export class CatalogSourceError extends Error {}

export function sourceTimeout(signal?: AbortSignal, ms = 15_000) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  note?: string;
  // Coleta vagas brutas. Deve lancar erro se a fonte falhar (o pipeline trata
  // a falha de forma isolada, sem derrubar as outras fontes).
  collect(options?: CollectionOptions): Promise<RawJob[]>;
}
