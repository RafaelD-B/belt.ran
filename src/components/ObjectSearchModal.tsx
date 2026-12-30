import { useEffect, useMemo, useRef, useState } from "react";
import { allCompletionCatalogs } from "../catalog";
import { searchObjects, type ObjectHit, type SearchEntry } from "../objectsearch";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

/** Busca global de objetos (⌘P): tabelas/colunas de todas as conexões
 *  conectadas. Enter abre um SELECT na tabela escolhida. */
export function ObjectSearchModal({
  profiles,
  onClose,
  onPick,
}: {
  profiles: ConnectionProfile[];
  onClose: () => void;
  onPick: (hit: ObjectHit) => void;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Monta as entradas: cada catálogo em cache + rótulo da conexão (resolvendo
  // bancos derivados "real::banco").
  const entries = useMemo<SearchEntry[]>(() => {
    const byId = new Map(profiles.map((p) => [p.id, p]));
    const out: SearchEntry[] = [];
    for (const [id, catalog] of allCompletionCatalogs()) {
      const realId = id.includes("::") ? id.slice(0, id.indexOf("::")) : id;
      const real = byId.get(realId);
      if (!real) continue;
      const db = id.includes("::") ? id.slice(id.indexOf("::") + 2) : "";
      out.push({ id, connLabel: db ? `${real.name} ▸ ${db}` : real.name, catalog });
    }
    return out;
  }, [profiles]);

  const hits = useMemo(() => searchObjects(entries, q), [entries, q]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(".os-hit.sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const choose = (h: ObjectHit | undefined) => {
    if (h) {
      onPick(h);
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal obj-search" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="os-input"
          placeholder={t("osearch.placeholder")}
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(hits.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(hits[sel]);
            }
          }}
        />
        <div className="os-list" ref={listRef}>
          {q && hits.length === 0 && (
            <div className="os-empty dim">
              {entries.length === 0
                ? t("osearch.connectFirst")
                : t("osearch.empty")}
            </div>
          )}
          {hits.map((h, i) => (
            <div
              key={`${h.id}/${h.ns}.${h.table}.${h.column ?? ""}`}
              className={`os-hit ${i === sel ? "sel" : ""}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => choose(h)}
            >
              <span className="os-name">
                {h.ns}.<b>{h.table}</b>
                {h.column && <span className="os-col"> · {h.column}</span>}
              </span>
              <span className="os-conn">{h.connLabel}</span>
            </div>
          ))}
        </div>
        <div className="os-foot dim">{t("osearch.keys")}</div>
      </div>
    </div>
  );
}
