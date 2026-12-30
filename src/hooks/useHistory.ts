import { useEffect, useState } from "react";
import { clearHistory, deleteHistoryBefore, initHistory, loadHistory } from "../history";
import type { HistoryEntry } from "../history";
import { t, tn } from "../i18n";

type AskConfirm = (title: string, message: string, opts?: { confirmLabel?: string; danger?: boolean }) => Promise<boolean>;

/** Estado do histórico de consultas (SQLite no app) + apagar tudo / as mais antigas, com confirmação. */
export function useHistory(askConfirm: AskConfirm) {
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory);
  useEffect(() => void initHistory().then(setHistory), []);
  const confirmed = async (msg: string, run: () => Promise<HistoryEntry[]>) => {
    if (await askConfirm(t("qw.history"), msg, { danger: true, confirmLabel: t("common.remove") })) setHistory(await run());
  };
  return {
    history,
    setHistory,
    clearAll: () => void confirmed(t("qw.clearConfirm"), clearHistory),
    pruneOlder: (days: number) =>
      void confirmed(tn("qw.pruneConfirm", days), async () => (await deleteHistoryBefore(new Date(Date.now() - days * 864e5))).list),
  };
}
