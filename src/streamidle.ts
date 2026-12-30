// Decide quais streams estão OCIOSOS e devem ser encerrados (libera a transação
// read-only do PG que um stream abandonado mantém aberta). Lógica pura, testável;
// a varredura por timer e o streamStop vivem no App.

export const IDLE_STREAM_MS = 60_000;

interface StreamTab {
  id: string;
  stream: { id: string; done: boolean } | null;
}

export interface IdleStream {
  tabId: string;
  streamId: string;
}

/**
 * Streams ativos (não `done`) cuja última atividade (mapa `seen`: streamId → ms)
 * passou de `idleMs`. Streams ainda não vistos NÃO são encerrados (o chamador
 * registra o instante em que aparecem).
 */
export function idleStreamsToStop(
  tabs: StreamTab[],
  seen: Map<string, number>,
  now: number,
  idleMs: number,
): IdleStream[] {
  const out: IdleStream[] = [];
  for (const t of tabs) {
    if (t.stream && !t.stream.done) {
      const last = seen.get(t.stream.id);
      if (last !== undefined && now - last > idleMs) {
        out.push({ tabId: t.id, streamId: t.stream.id });
      }
    }
  }
  return out;
}
