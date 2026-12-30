import { useEffect, useMemo, useRef, useState } from "react";
import { fuzzyRank } from "../fuzzy";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

export interface PaletteAction {
  /** Identidade estável para os recentes; cai no label se ausente. */
  id?: string;
  label: string;
  hint?: string;
  /** Agrupa o comando quando a busca está vazia (rótulo: palette.cat.<id>). */
  category?: PaletteCategory;
  /** Termos extras que também casam na busca (não exibidos). */
  keywords?: string;
  run: () => void;
}

interface Props {
  actions: PaletteAction[];
  onClose: () => void;
}

const RECENT_KEY = "beltran.paletteRecent";
const RECENT_MAX = 6;
/** Ordem de exibição das categorias quando a busca está vazia. */
const CATEGORY_ORDER = [
  "query",
  "editor",
  "result",
  "connection",
  "navigation",
  "library",
  "saved",
  "tools",
  "app",
  "general",
] as const;

export type PaletteCategory = (typeof CATEGORY_ORDER)[number];
const DEFAULT_CATEGORY: PaletteCategory = "general";

const actionId = (a: PaletteAction) => a.id ?? a.label;

function loadRecent(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pushRecent(id: string) {
  const next = [id, ...loadRecent().filter((x) => x !== id)].slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

interface Row {
  action: PaletteAction;
  positions: number[];
}
interface Group {
  name: string | null;
  rows: Row[];
}

/** Realça os caracteres casados pela busca fuzzy. */
function Highlight({ text, positions }: { text: string; positions: number[] }) {
  if (positions.length === 0) return <>{text}</>;
  const set = new Set(positions);
  return (
    <>
      {text.split("").map((ch, i) =>
        set.has(i) ? (
          <mark key={i} className="palette-match">
            {ch}
          </mark>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  );
}

export function CommandPalette({ actions, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Agrupamento: com busca → lista única ranqueada; sem busca → recentes +
  // categorias na ordem definida. `flat` é a sequência navegável por teclado.
  const { groups, flat } = useMemo(() => {
    if (query.trim()) {
      const ranked = fuzzyRank(query, actions, (a) => `${a.label} ${a.keywords ?? ""}`);
      const rows = ranked.map((r) => ({ action: r.item, positions: r.positions }));
      return { groups: [{ name: null, rows }] as Group[], flat: rows };
    }
    const byCat = new Map<PaletteCategory, Row[]>();
    for (const a of actions) {
      const cat = a.category ?? DEFAULT_CATEGORY;
      const row = { action: a, positions: [] as number[] };
      (byCat.get(cat) ?? byCat.set(cat, []).get(cat)!).push(row);
    }
    const recentIds = loadRecent();
    const recentRows: Row[] = recentIds
      .map((id) => actions.find((a) => actionId(a) === id))
      .filter((a): a is PaletteAction => !!a)
      .map((a) => ({ action: a, positions: [] }));

    const cats = [...byCat.keys()].sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    const groups: Group[] = [];
    if (recentRows.length) groups.push({ name: t("palette.recent"), rows: recentRows });
    for (const c of cats) groups.push({ name: t(`palette.cat.${c}`), rows: byCat.get(c)! });

    const flat = groups.flatMap((g) => g.rows);
    return { groups, flat };
  }, [actions, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    setSelected(0);
  }, [query]);
  useEffect(() => {
    rowRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const run = (row: Row | undefined) => {
    if (!row) return;
    pushRecent(actionId(row.action));
    onClose();
    row.action.run();
  };

  // Índice de cada row dentro de `flat`, para casar seleção entre os grupos.
  let cursor = -1;

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          placeholder={t("palette.placeholder")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelected((s) => Math.min(s + 1, flat.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelected((s) => Math.max(s - 1, 0));
            } else if (e.key === "Home") {
              e.preventDefault();
              setSelected(0);
            } else if (e.key === "End") {
              e.preventDefault();
              setSelected(flat.length - 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(flat[selected]);
            }
          }}
        />
        <div className="palette-list">
          {groups.map((group) => (
            <div key={group.name ?? "__ranked"} className="palette-group">
              {group.name && <div className="palette-group-title">{group.name}</div>}
              {group.rows.map((row) => {
                cursor += 1;
                const i = cursor;
                return (
                  <button
                    key={actionId(row.action) + i}
                    ref={(el) => {
                      rowRefs.current[i] = el;
                    }}
                    className={`palette-item ${i === selected ? "active" : ""}`}
                    onMouseMove={() => setSelected(i)}
                    onClick={() => run(row)}
                  >
                    <span className="palette-label">
                      <Highlight text={row.action.label} positions={row.positions} />
                    </span>
                    {row.action.hint && <span className="palette-hint">{row.action.hint}</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {flat.length === 0 && <div className="palette-empty">{t("palette.empty")}</div>}
        </div>
      </div>
    </div>
  );
}
