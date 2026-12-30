import { useEffect, useState } from "react";
import {
  BLUELIGHT_EVENT,
  BLUELIGHT_KEY,
  isBlueLightActive,
  loadBlueLight,
  saveBlueLight,
  tintCss,
  type BlueLightConfig,
} from "../bluelight";

/** Config do modo luz azul, sincronizada entre o menu, o véu e as outras janelas. */
export function useBlueLight(): [BlueLightConfig, (c: BlueLightConfig) => void] {
  const [cfg, setCfg] = useState<BlueLightConfig>(loadBlueLight);
  useEffect(() => {
    const onEvent = () => setCfg(loadBlueLight());
    const onStorage = (e: StorageEvent) => e.key === BLUELIGHT_KEY && onEvent();
    window.addEventListener(BLUELIGHT_EVENT, onEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BLUELIGHT_EVENT, onEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return [cfg, saveBlueLight];
}

/** O véu quente. Fica por cima de tudo, não captura cliques e acompanha a virada do dia no modo «noite». */
export function BlueLightOverlay() {
  const [cfg] = useBlueLight();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (cfg.mode !== "night") return;
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, [cfg.mode]);
  if (!isBlueLightActive(cfg, cfg.mode === "night" ? now : new Date())) return null;
  return <div className="bluelight-veil" style={{ background: tintCss(cfg.level) }} aria-hidden />;
}
