import { useEffect, useState } from "react";
import { DOG_PATH, DOG_VIEWBOX } from "../dogpath";

/** Aparece rápido (feedback ágil), mas não pisca numa query relâmpago. */
const APPEAR_AFTER_MS = 350;

/**
 * Mascote de espera: o salsicha correndo (silhueta vetorizada dos frames) com
 * galope em CSS + linhas de velocidade. Aparece quando a query demora. Leve
 * (um path SVG, sem GIF) e colorível pelo tema (currentColor).
 *
 * `startedAt` (epoch ms) ancora o cronômetro no INÍCIO REAL da query — não no
 * mount do componente — para o tempo não resetar ao trocar de aba e voltar.
 */
export function RunningDog({ startedAt }: { startedAt?: number }) {
  const start = startedAt ?? Date.now();
  const elapsedMs = () => Date.now() - start;
  // Já rodando há mais que o limiar (ex.: voltou pra aba)? Mostra na hora.
  const [visible, setVisible] = useState(() => elapsedMs() >= APPEAR_AFTER_MS);
  const [secs, setSecs] = useState(() => Math.floor(elapsedMs() / 1000));

  useEffect(() => {
    const show = visible ? undefined : setTimeout(() => setVisible(true), APPEAR_AFTER_MS - elapsedMs());
    const tick = setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 250);
    return () => {
      if (show) clearTimeout(show);
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  if (!visible) return null;

  return (
    <div className="running-dog">
      <div className="running-dog-scene" aria-hidden>
        <span className="running-dog-lines">
          <span />
          <span />
          <span />
        </span>
        <svg className="running-dog-svg" viewBox={DOG_VIEWBOX} preserveAspectRatio="xMidYMax meet">
          <path d={DOG_PATH} fill="currentColor" />
        </svg>
        <span className="running-dog-ground" />
      </div>
      <span className="running-dog-label">executando… {secs}s</span>
    </div>
  );
}
