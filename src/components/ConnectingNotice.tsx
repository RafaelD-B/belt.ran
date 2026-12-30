import { useEffect, useState } from "react";
import { t } from "../i18n";

/** Depois de quantos segundos sugerir conferir rede/VPN/firewall. */
export const SLOW_CONNECT_S = 8;

interface Props {
  /** Nome da conexão sendo aberta. */
  name: string;
  /** Epoch (ms) do início da tentativa — âncora do cronômetro. */
  since: number;
  onCancel: () => void;
}

/**
 * Aviso no lugar dos resultados enquanto a aba abre a conexão: tempo correndo e
 * Cancelar. Em banco remoto a conexão pode levar segundos; sem isto a aba
 * parecia «desconectada» e sem resposta.
 */
export function ConnectingNotice({ name, since, onCancel }: Props) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="grid-message dim connecting-notice" role="status" aria-live="polite">
      <span>{t("conn.connectingTo", { name, s: secs })}</span>
      {secs >= SLOW_CONNECT_S && <span className="connecting-slow"> {t("conn.connectingSlow")}</span>}
      <div>
        <button onClick={onCancel}>{t("toolbar.cancel")}</button>
      </div>
    </div>
  );
}
