import { useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { allTags, currentSql } from "../savedqueries";
import type { QueryFolder, SavedQuery } from "../savedqueries";
import { fuzzyRank } from "../fuzzy";
import { ENGINES } from "../engines";
import { NOTEBOOKS_ENABLED } from "../features";
import { highlightSql } from "../sqlhl";
import { oneLine } from "../queryhistory";
import { BookmarkIcon, Chevron, CloseIcon, FoldersIcon, MoreIcon, NotebookIcon, PlusIcon, StarIcon } from "./Icons";
import type { QueryLibrary as Library } from "../hooks/useQueryLibrary";
import type { MenuItem } from "./ContextMenu";
// `tr` (e não `t`): este arquivo usa `t` para tags em vários callbacks.
import { fmtDate, t as tr, tn } from "../i18n";

type View =
  | { kind: "all" }
  | { kind: "starred" }
  | { kind: "folder"; id: string }
  | { kind: "tag"; tag: string };

interface Props {
  library: Library;
  onOpenQuery: (q: SavedQuery) => void;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  askText: (
    title: string,
    initial: string,
    onConfirm: (value: string) => void,
    opts?: { placeholder?: string; confirmLabel?: string },
  ) => void;
}

const DND_TYPE = "text/beltran-query";

type SortMode = "recent" | "name" | "manual";
const SORT_KEY = "beltran.librarySort";

/** Tempo relativo enxuto, no idioma da UI. */
function relTime(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return tr("lib.time.now");
  if (s < 3600) return tr("lib.time.minutes", { n: Math.floor(s / 60) });
  if (s < 86400) return tr("lib.time.hours", { n: Math.floor(s / 3600) });
  if (s < 172800) return tr("lib.time.yesterday");
  return fmtDate(ts, { dateStyle: "short" });
}

function readSort(): SortMode {
  try {
    return (localStorage.getItem(SORT_KEY) as SortMode) || "recent";
  } catch {
    return "recent";
  }
}

/**
 * Aba «Salvas» da janela Consultas: pastas/favoritas/tags à esquerda, lista no meio e o SQL da
 * consulta selecionada à direita. Clique seleciona; duplo-clique ou Enter abre numa aba nova.
 */
export function SavedBrowser({ library, onOpenQuery, showMenu, askText }: Props) {
  const { folders } = library;
  // Com os cadernos desligados, a biblioteca mostra só consultas.
  const queries = useMemo(
    () => (NOTEBOOKS_ENABLED ? library.queries : library.queries.filter((q) => q.kind !== "doc")),
    [library.queries],
  );
  const [view, setView] = useState<View>({ kind: "all" });
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string | "root" | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newTag, setNewTag] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>(readSort);
  const [reorderTarget, setReorderTarget] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    try {
      localStorage.setItem(SORT_KEY, sortMode);
    } catch {
      /* armazenamento indisponível: fica só nesta sessão */
    }
  }, [sortMode]);

  const tags = useMemo(() => allTags(queries), [queries]);
  const childrenOf = useMemo(() => {
    const m = new Map<string | null, QueryFolder[]>();
    for (const f of folders) {
      const arr = m.get(f.parentId) ?? [];
      arr.push(f);
      m.set(f.parentId, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.name.localeCompare(b.name));
    return m;
  }, [folders]);

  const folderName = (id: string) => folders.find((f) => f.id === id)?.name ?? "?";

  // Consultas do recorte atual (view), depois busca fuzzy.
  const visible = useMemo(() => {
    let base = queries;
    if (view.kind === "starred") base = base.filter((q) => q.starred);
    else if (view.kind === "folder") base = base.filter((q) => q.folderId === view.id);
    else if (view.kind === "tag") base = base.filter((q) => q.tags.includes(view.tag));
    if (search.trim()) {
      return fuzzyRank(
        search,
        base,
        (q) => `${q.name} ${q.description ?? ""} ${q.tags.join(" ")} ${currentSql(q)}`,
      ).map((r) => r.item);
    }
    if (sortMode === "name") return [...base].sort((a, b) => a.name.localeCompare(b.name));
    if (sortMode === "manual") return base; // ordem do array persistido
    return [...base].sort((a, b) => b.updatedAt - a.updatedAt); // recentes
  }, [queries, view, search, sortMode]);

  const selected = visible.find((q) => q.id === selectedId) ?? visible[0] ?? null;

  // Reordenar só faz sentido no modo manual e sem busca ativa.
  const canReorder = sortMode === "manual" && !search.trim();

  useEffect(() => {
    if (selected) rowRefs.current.get(selected.id)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const move = (delta: number) => {
    if (visible.length === 0) return;
    const i = selected ? visible.indexOf(selected) : -1;
    setSelectedId(visible[Math.max(0, Math.min(visible.length - 1, i + delta))].id);
  };

  const countFor = (v: View): number => {
    if (v.kind === "all") return queries.length;
    if (v.kind === "starred") return queries.filter((q) => q.starred).length;
    if (v.kind === "folder") return queries.filter((q) => q.folderId === v.id).length;
    return queries.filter((q) => q.tags.includes(v.tag)).length;
  };

  const viewTitle = (): string => {
    if (view.kind === "all") return tr("lib.allQueries");
    if (view.kind === "starred") return tr("lib.starred");
    if (view.kind === "folder") return folderName(view.id);
    return `#${view.tag}`;
  };

  const newFolder = (parentId: string | null) =>
    askText(tr("library.newFolder"), "", (name) => name.trim() && library.addFolder(name, parentId), {
      placeholder: tr("lib.folderPlaceholder"),
      confirmLabel: tr("common.create"),
    });

  const dropQuery = (folderId: string | null, e: React.DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData(DND_TYPE);
    if (id) library.move(id, folderId);
    setDropTarget(null);
  };

  const rename = (q: SavedQuery) =>
    askText(tr("library.renameQuery"), q.name, (n) => n.trim() && library.rename(q.id, n), {
      confirmLabel: tr("common.rename"),
    });
  const describe = (q: SavedQuery) =>
    askText(tr("lib.description"), q.description ?? "", (d) => library.describe(q.id, d), {
      placeholder: tr("lib.descriptionPlaceholder"),
      confirmLabel: tr("common.save"),
    });

  const cardMenu = (q: SavedQuery): MenuItem[] => {
    const items: MenuItem[] = [
      { label: tr("lib.menu.openInTab"), onClick: () => onOpenQuery(q) },
      { label: tr("lib.menu.rename"), onClick: () => rename(q) },
      { label: tr("lib.menu.describe"), onClick: () => describe(q) },
      { separator: true },
      { label: tr(q.starred ? "lib.menu.unstar" : "lib.menu.star"), onClick: () => library.star(q.id) },
      { label: tr("lib.menu.duplicate"), onClick: () => library.duplicate(q.id) },
      { separator: true },
    ];
    // mover
    if (q.folderId !== null) items.push({ label: tr("lib.menu.moveRoot"), onClick: () => library.move(q.id, null) });
    for (const f of folders) {
      if (f.id === q.folderId) continue;
      items.push({ label: tr("lib.menu.moveTo", { name: f.name }), onClick: () => library.move(q.id, f.id) });
    }
    // versões
    if (q.versions.length > 1) {
      items.push({ separator: true });
      q.versions.slice(1).forEach((v, i) =>
        items.push({
          label: tr("lib.menu.restoreVersion", { date: fmtDate(v.savedAt) }),
          onClick: () => library.restore(q.id, i + 1),
        }),
      );
    }
    items.push({ separator: true });
    items.push({ label: tr("common.remove"), danger: true, onClick: () => library.remove(q.id) });
    return items;
  };

  const folderMenu = (f: QueryFolder): MenuItem[] => [
    { label: tr("lib.menu.rename"), onClick: () => askText(tr("library.renameFolder"), f.name, (n) => library.renameFolder(f.id, n), { confirmLabel: tr("common.rename") }) },
    { label: tr("explorer.menu.newSubfolder"), onClick: () => newFolder(f.id) },
    {
      label: tr("conn.modal.color"),
      swatches: {
        colors: ["#bd93f9", "#57c9a5", "#e0a05c", "#e05c5c", "#5cc4e0", "#ffd23e", null],
        onPick: (c) => library.colorFolder(f.id, c ?? undefined),
      },
    },
    { separator: true },
    { label: tr("lib.menu.removeFolder"), danger: true, onClick: () => library.deleteFolder(f.id) },
  ];

  // Árvore de pastas (recursiva, com recuo e colapso).
  const renderFolders = (parentId: string | null, depth: number): React.ReactNode =>
    (childrenOf.get(parentId) ?? []).map((f) => {
      const kids = childrenOf.get(f.id) ?? [];
      const isCollapsed = collapsed.has(f.id);
      const active = view.kind === "folder" && view.id === f.id;
      return (
        <div key={f.id}>
          <div
            className={`lib-rail-item ${active ? "active" : ""} ${dropTarget === f.id ? "drop" : ""}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => setView({ kind: "folder", id: f.id })}
            onContextMenu={(e) => showMenu(e, folderMenu(f))}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTarget(f.id);
            }}
            onDragLeave={() => setDropTarget((t) => (t === f.id ? null : t))}
            onDrop={(e) => dropQuery(f.id, e)}
          >
            {kids.length > 0 ? (
              <button
                className="lib-caret"
                aria-label={tr(isCollapsed ? "lib.expandFolder" : "lib.collapseFolder")}
                aria-expanded={!isCollapsed}
                onClick={(e) => {
                  e.stopPropagation();
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    next.has(f.id) ? next.delete(f.id) : next.add(f.id);
                    return next;
                  });
                }}
              >
                <Chevron open={!isCollapsed} />
              </button>
            ) : (
              <span className="lib-caret-spacer" />
            )}
            <span className="lib-folder-dot" style={{ background: f.color ?? "var(--text-dim)" }} />
            <span className="lib-rail-label">{f.name}</span>
            <span className="lib-rail-count">{countFor({ kind: "folder", id: f.id })}</span>
          </div>
          {!isCollapsed && renderFolders(f.id, depth + 1)}
        </div>
      );
    });

  const addTag = (q: SavedQuery) => {
    const t = newTag.trim().replace(/^#/, "");
    if (t && !q.tags.includes(t)) library.setTags(q.id, [...q.tags, t]);
    setNewTag("");
  };

  return (
    <div
      className="library-body qb-body"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).classList.contains("tag-input")) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          move(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          move(-1);
        } else if (e.key === "Enter" && selected) {
          e.preventDefault();
          onOpenQuery(selected);
        }
      }}
    >
      <aside className="library-rail">
        <div
          className={`lib-rail-item ${view.kind === "all" ? "active" : ""} ${dropTarget === "root" ? "drop" : ""}`}
          onClick={() => setView({ kind: "all" })}
          onDragOver={(e) => {
            e.preventDefault();
            setDropTarget("root");
          }}
          onDragLeave={() => setDropTarget((t) => (t === "root" ? null : t))}
          onDrop={(e) => dropQuery(null, e)}
        >
          <span className="lib-caret-spacer" />
          <FoldersIcon />
          <span className="lib-rail-label">{tr("lib.all")}</span>
          <span className="lib-rail-count">{countFor({ kind: "all" })}</span>
        </div>
        <div className={`lib-rail-item ${view.kind === "starred" ? "active" : ""}`} onClick={() => setView({ kind: "starred" })}>
          <span className="lib-caret-spacer" />
          <StarIcon filled />
          <span className="lib-rail-label">{tr("lib.starred")}</span>
          <span className="lib-rail-count">{countFor({ kind: "starred" })}</span>
        </div>

        <div className="lib-rail-section">
          <span>{tr("lib.folders")}</span>
          <button className="lib-rail-add" title={tr("library.newFolder")} onClick={() => newFolder(null)}>
            <PlusIcon />
          </button>
        </div>
        {folders.length === 0 && <div className="lib-rail-empty">{tr("lib.noFolders")}</div>}
        {renderFolders(null, 0)}

        {tags.length > 0 && (
          <>
            <div className="lib-rail-section">
              <span>Tags</span>
            </div>
            <div className="lib-tags">
              {tags.map((tag) => (
                <button
                  key={tag}
                  className={`lib-tag ${view.kind === "tag" && view.tag === tag ? "active" : ""}`}
                  onClick={() => setView({ kind: "tag", tag })}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </>
        )}

        {/* Os agentes (servidor MCP) leem do mesmo banco — opt-in. */}
        <div className="qb-rail-foot">
          <label className="library-agent-docs" title={tr("lib.agentDocsHint")}>
            <input type="checkbox" checked={library.agentDocs} onChange={(e) => void library.setAgentDocs(e.target.checked)} />
            {tr("lib.agentDocs")}
          </label>
        </div>
      </aside>

      <main className="library-main qb-list">
        {library.error && (
          <div className="library-banner" role="alert">
            {library.error}
          </div>
        )}
        {library.migrated > 0 && (
          <div className="library-banner info" role="status">
            {tn("lib.importedToDb", library.migrated)}
          </div>
        )}
        <div className="qb-list-head">
          <input
            className="qb-search"
            autoFocus
            value={search}
            placeholder={tr("lib.searchPlaceholder")}
            spellCheck={false}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="qb-sort"
            aria-label={tr("lib.sort")}
            title={tr("lib.sort")}
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
          >
            <option value="recent">{tr("lib.sort.recent")}</option>
            <option value="name">{tr("lib.sort.name")}</option>
            <option value="manual">{tr("lib.sort.manual")}</option>
          </select>
        </div>
        <div className="qb-subhead">
          <b>{viewTitle()}</b> <span className="qb-dim">· {tn("lib.queries", visible.length)}</span>
          {canReorder && visible.length > 1 && <span className="qb-dim"> · {tr("lib.reorderHint")}</span>}
        </div>

        <div className="qb-scroll" role="listbox" aria-label={viewTitle()}>
          {visible.length === 0 && (
            <div className="library-empty">{queries.length === 0 ? tr("lib.empty") : tr("lib.emptyFiltered")}</div>
          )}
          {visible.map((q) => (
            <div
              key={q.id}
              ref={(el) => {
                if (el) rowRefs.current.set(q.id, el);
                else rowRefs.current.delete(q.id);
              }}
              role="option"
              aria-selected={selected?.id === q.id}
              className={`qb-row saved ${selected?.id === q.id ? "selected" : ""} ${reorderTarget === q.id ? "reorder-target" : ""}`}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DND_TYPE, q.id)}
              onDragOver={
                canReorder
                  ? (e) => {
                      e.preventDefault();
                      setReorderTarget(q.id);
                    }
                  : undefined
              }
              onDragLeave={canReorder ? () => setReorderTarget((t) => (t === q.id ? null : t)) : undefined}
              onDrop={
                canReorder
                  ? (e) => {
                      e.preventDefault();
                      const id = e.dataTransfer.getData(DND_TYPE);
                      if (id) library.reorder(id, q.id);
                      setReorderTarget(null);
                    }
                  : undefined
              }
              onClick={() => setSelectedId(q.id)}
              onDoubleClick={() => onOpenQuery(q)}
              onContextMenu={(e) => {
                setSelectedId(q.id);
                showMenu(e, cardMenu(q));
              }}
              title={tr("qw.openHint")}
            >
              <button
                className={`query-card-star ${q.starred ? "on" : ""}`}
                title={tr(q.starred ? "lib.menu.unstar" : "lib.menu.star")}
                aria-label={tr(q.starred ? "lib.menu.unstar" : "lib.menu.star")}
                aria-pressed={q.starred}
                onClick={(e) => {
                  e.stopPropagation();
                  library.star(q.id);
                }}
              >
                <StarIcon filled={q.starred} />
              </button>
              <span className="qb-row-main">
                <span className="qb-row-name">
                  {q.kind === "doc" && <NotebookIcon />} {q.name}
                  {q.conflict && <span className="query-card-badge conflict">{tr("lib.conflictBadge")}</span>}
                </span>
                <span className="qb-sql-line">{q.description || oneLine(currentSql(q))}</span>
              </span>
              <span className="qb-row-meta">{relTime(q.updatedAt)}</span>
            </div>
          ))}
        </div>
      </main>

      <section className="qb-preview" aria-label={tr("qw.preview")}>
        {!selected ? (
          <div className="library-empty">{tr("qw.selectOne")}</div>
        ) : (
          <>
            <div className="qb-preview-head">
              <div className="qb-preview-title">
                <BookmarkIcon filled /> <span>{selected.name}</span>
                <span style={{ flex: 1 }} />
                <button
                  className="icon-btn"
                  title={tr("lib.actions")}
                  aria-label={tr("lib.actions")}
                  onClick={(e) => showMenu(e, cardMenu(selected))}
                >
                  <MoreIcon />
                </button>
              </div>
              {selected.description ? (
                <p className="qb-desc" onDoubleClick={() => describe(selected)}>
                  {selected.description}
                </p>
              ) : (
                <button className="qb-link" onClick={() => describe(selected)}>
                  {tr("qw.addDescription")}
                </button>
              )}
              <dl className="qb-facts">
                {selected.driver && (
                  <>
                    <dt>{tr("qw.engine")}</dt>
                    <dd>{ENGINES[selected.driver]?.label ?? selected.driver}</dd>
                  </>
                )}
                <dt>{tr("qw.updated")}</dt>
                <dd>
                  {fmtDate(selected.updatedAt, { dateStyle: "medium", timeStyle: "short" })}
                  {selected.versions.length > 1 && (
                    <span className="qb-dim"> · {tn("lib.versions", selected.versions.length)}</span>
                  )}
                </dd>
                {selected.folderId && (
                  <>
                    <dt>{tr("qw.folder")}</dt>
                    <dd>{folderName(selected.folderId)}</dd>
                  </>
                )}
                <dt>Tags</dt>
                <dd className="qb-tags">
                  {selected.tags.map((tg) => (
                    <span key={tg} className="query-card-tag editable">
                      #{tg}
                      <button
                        className="tag-x"
                        title={tr("lib.removeTag")}
                        aria-label={tr("lib.removeTag")}
                        onClick={() => library.setTags(selected.id, selected.tags.filter((x) => x !== tg))}
                      >
                        <CloseIcon />
                      </button>
                    </span>
                  ))}
                  <input
                    className="tag-input"
                    value={newTag}
                    placeholder={tr("lib.addTag")}
                    spellCheck={false}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addTag(selected);
                      } else if (e.key === "Escape" && newTag) {
                        e.stopPropagation(); // Esc limpa a tag digitada; não fecha a janela
                        setNewTag("");
                      }
                    }}
                    onBlur={() => addTag(selected)}
                  />
                </dd>
              </dl>
            </div>
            <pre className="qb-sql" dangerouslySetInnerHTML={{ __html: highlightSql(currentSql(selected)) }} />
            <div className="qb-actions">
              <button className="primary" onClick={() => onOpenQuery(selected)}>
                {tr("lib.menu.openInTab")}
              </button>
              <button onClick={() => void navigator.clipboard?.writeText(currentSql(selected))}>{tr("qw.copy")}</button>
              <button onClick={() => rename(selected)}>{tr("lib.menu.rename")}</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
