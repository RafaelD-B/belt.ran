import { useEffect, useState } from "react";
import { searchMcpRegistry, draftFromRegistry, type RegistryServer } from "../mcpregistry";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

/** Catálogo de servidores MCP (registro oficial): busca e pré-preenche uma
 *  conexão a partir do servidor escolhido. */
export function McpRegistryModal({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (draft: ConnectionProfile) => void;
}) {
  const [query, setQuery] = useState("");
  const [servers, setServers] = useState<RegistryServer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      setServers(await searchMcpRegistry(q));
    } catch (e) {
      setError(String(e));
      setServers([]);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void run("");
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal mcp-catalog" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t("explorer.mcpCatalog")}</h2>
        <p className="dim mcp-catalog-sub">
          {t("mcpcat.hint")}
        </p>
        <form
          className="mcp-catalog-search"
          onSubmit={(e) => {
            e.preventDefault();
            void run(query);
          }}
        >
          <input
            autoFocus
            placeholder={t("mcpcat.searchPlaceholder")}
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="rt-btn">
            {t("common.search")}
          </button>
        </form>

        {loading && <div className="dim mcp-catalog-msg">{t("mcpcat.loading")}</div>}
        {error && <div className="conn-error mcp-catalog-msg">Falha ao consultar o registro: {error}</div>}
        {!loading && !error && servers.length === 0 && (
          <div className="dim mcp-catalog-msg">{t("mcpcat.empty")}</div>
        )}

        <div className="mcp-catalog-list">
          {servers.map((s) => (
            <div key={s.name} className="mcp-catalog-item">
              <div className="mcp-cat-main">
                <div className="mcp-cat-title">
                  {s.title}
                  <span className={`mcp-badge ${s.transport}`}>{s.transport}</span>
                  {s.version && <span className="mcp-cat-ver">v{s.version}</span>}
                </div>
                {s.description && <div className="mcp-cat-desc dim">{s.description}</div>}
                <div className="mcp-cat-target" title={s.target}>
                  {s.target}
                </div>
                {s.requiredEnv.length > 0 && (
                  <div className="mcp-cat-env">requer: {s.requiredEnv.join(", ")}</div>
                )}
              </div>
              <button className="rt-btn mcp-cat-use" onClick={() => onPick(draftFromRegistry(s))}>
                {t("mcpcat.use")}
              </button>
            </div>
          ))}
        </div>

        <div className="mcp-catalog-actions">
          <button className="rt-btn" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
