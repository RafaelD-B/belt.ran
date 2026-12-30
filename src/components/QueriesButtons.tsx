import { BookmarkIcon, ClockIcon } from "./Icons";
import type { QueriesTab } from "./QueriesWindow";
import { t } from "../i18n";
import { kbd } from "../platform";

/** Atalhos da janela «Consultas» no topo da barra lateral (e na barra recolhida). */
export function QueriesButtons({ onOpen, className }: { onOpen: (tab: QueriesTab) => void; className: string }) {
  return (
    <>
      <button
        className={className}
        title={`${t("qw.history")} (${kbd("Y")})`}
        aria-label={t("qw.history")}
        onClick={() => onOpen("history")}
      >
        <ClockIcon />
      </button>
      <button className={className} title={t("qw.saved")} aria-label={t("qw.saved")} onClick={() => onOpen("saved")}>
        <BookmarkIcon />
      </button>
    </>
  );
}
