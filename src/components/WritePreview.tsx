import { useEffect, useRef, useState } from "react";
import { closeSession, createSession, execute, keychainGet, readAppStore } from "../api";
import type { AgentApprovalRequest } from "../agentaudit";
import { gateAsProfile, gateSecretKey, GATES_STORE, parseGates } from "../gates";
import { t } from "../i18n";
import { diffRows, parseSimpleWrite, PREVIEW_COUNT_CAP, previewQueries, type DiffCell } from "../writepreview";
import type { DriverKind } from "../types";

/** A prévia desiste depois disto: o pedido do agente expira em 120 s e a pessoa não espera uma varredura. */
export const PREVIEW_TIMEOUT_MS = 8_000;

type State =
  | { s: "none" }
  | { s: "loading" }
  | { s: "ready"; count: number; capped: boolean; diff: DiffCell[][]; hasSet: boolean }
  | { s: "error"; msg: string };

/**
 * Prévia da escrita na janela de aprovação: «atinge N linhas» e antes → depois. Nunca executa a escrita:
 * roda SELECTs derivados dela numa sessão SOMENTE LEITURA com a credencial do Gate. Só para o caso simples
 * (UPDATE/DELETE de uma tabela, em PostgreSQL/MySQL/SQLite/ClickHouse); do contrário, não mostra nada.
 */
export function WritePreview({ req }: { req: AgentApprovalRequest }) {
  const [state, setState] = useState<State>({ s: "none" });
  const sid = useRef<string | null>(null);

  useEffect(() => {
    const write = parseSimpleWrite(req.query);
    const q = write ? previewQueries(req.driver as DriverKind, write) : null;
    if (!write || !q) {
      setState({ s: "none" });
      return;
    }
    let alive = true;
    setState({ s: "loading" });
    const cleanup = () => {
      if (sid.current) void closeSession(sid.current).catch(() => {});
      sid.current = null;
    };
    const run = async () => {
      const gate = parseGates(await readAppStore(GATES_STORE)).find((g) => g.id === req.connection_id);
      if (!gate) throw new Error("gate");
      const pw = await keychainGet(gateSecretKey(gate.id));
      // readOnly: a SESSÃO nasce somente-leitura no banco — o WHERE do agente nunca consegue escrever.
      const s = await createSession({ ...gateAsProfile(gate, pw), readOnly: true, database: req.database ?? gate.database });
      sid.current = s;
      const cnt = await execute(s, q.count, 1);
      const n = Number(cnt.result_sets[0]?.rows[0]?.[0] ?? 0);
      const sample = await execute(s, q.sample, 20);
      const rs = sample.result_sets[0];
      return {
        s: "ready" as const,
        count: n,
        capped: n > PREVIEW_COUNT_CAP,
        diff: diffRows(write, (rs?.columns ?? []).map((c) => c.name), (rs?.rows ?? []) as (string | null)[][]),
        hasSet: write.kind === "update",
      };
    };
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), PREVIEW_TIMEOUT_MS));
    Promise.race([run(), timeout])
      .then((r) => alive && setState(r))
      .catch((e) => alive && setState({ s: "error", msg: String(e?.message ?? e) }))
      .finally(cleanup);
    return () => {
      alive = false;
      cleanup();
    };
  }, [req.id, req.query, req.driver, req.connection_id, req.database]);

  if (state.s === "none") return null;
  if (state.s === "loading") return <p className="dim-text approval-preview">{t("approval.preview.loading")}</p>;
  if (state.s === "error") return <p className="dim-text approval-preview">{t("approval.preview.unavailable")}</p>;
  const all = state.count === 0 ? t("approval.preview.none") : t(state.capped ? "approval.preview.many" : "approval.preview.rows", { n: state.count });
  return (
    <div className="approval-preview">
      <p className={state.count === 0 ? "dim-text" : "approval-preview-count"}>{all}</p>
      {state.hasSet && state.diff.length > 0 && (
        // Caixa própria com rolagem: um diff grande não pode empurrar os botões de aprovar para fora da tela.
        <div className="approval-diff-scroll">
          <table className="approval-diff">
            <tbody>
              {state.diff.map((cells, i) => (
                <tr key={i}>
                  <td className="dim-text">#{i + 1}</td>
                  <td>
                    {cells.map((c) => (
                      <div key={c.col}>
                        <code>{c.col}</code>: <span className="diff-before">{c.before ?? "NULL"}</span> → <span className="diff-after">{c.isExpr ? `= ${c.after}` : c.after}</span>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
