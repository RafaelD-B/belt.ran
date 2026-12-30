import { useEffect, useMemo, useRef, useState } from "react";
import { clampColW, colSignature, fitColWidths, looksNumeric } from "../gridcols";
import { scrollLeftToReveal } from "../gridscroll";
import { CellViewer } from "./CellViewer";
import type { MenuItem } from "./ContextMenu";
import type { ResultSet } from "../types";
import { fmtNumber, t, tn } from "../i18n";
import { modalA11y } from "../modala11y";
import { ArrowOutIcon, CheckIcon, CloseIcon, CopyIcon, KeyLineIcon } from "./Icons";

const ROW_HEIGHT = 26;
const OVERSCAN = 10;

type CellPos = { row: number; col: number };
type Selection =
  // "cell": uma célula (âncora); com `focus`, uma FAIXA retangular âncora↔focus.
  | { kind: "cell"; row: number; col: number; focus?: CellPos }
  // "cells": conjunto aditivo (⌘/Ctrl+clique) de células — chaves "row:col".
  | { kind: "cells"; anchor: CellPos; keys: Set<string> }
  | { kind: "row"; row: number }
  | null;

const cellKey = (row: number, col: number) => `${row}:${col}`;

/**
 * Monta o TSV da seleção. `order` mapeia display→índice cru (para a faixa/
 * conjunto respeitarem a ordenação/filtro visíveis). Pura — testável.
 */
export function selectionToTsv(
  sel: Selection,
  order: number[],
  cols: number,
  valueAt: (row: number, col: number) => string | null,
): string {
  const cell = (r: number, c: number) => {
    const v = valueAt(r, c);
    return v === null ? "" : v;
  };
  if (!sel) return "";
  if (sel.kind === "row") {
    return Array.from({ length: cols }, (_, c) => cell(sel.row, c)).join("\t");
  }
  if (sel.kind === "cell") {
    if (!sel.focus) return cell(sel.row, sel.col);
    const aVi = order.indexOf(sel.row);
    const fVi = order.indexOf(sel.focus.row);
    const [v0, v1] = [Math.min(aVi, fVi), Math.max(aVi, fVi)];
    const [c0, c1] = [Math.min(sel.col, sel.focus.col), Math.max(sel.col, sel.focus.col)];
    const lines: string[] = [];
    for (let vi = v0; vi <= v1; vi++) {
      const raw = order[vi];
      const line: string[] = [];
      for (let c = c0; c <= c1; c++) line.push(cell(raw, c));
      lines.push(line.join("\t"));
    }
    return lines.join("\n");
  }
  // conjunto aditivo: agrupa por linha (na ordem visual) e ordena colunas.
  const parsed = [...sel.keys].map((k) => {
    const [r, c] = k.split(":").map(Number);
    return { r, c };
  });
  const byRow = new Map<number, number[]>();
  for (const { r, c } of parsed) (byRow.get(r) ?? byRow.set(r, []).get(r)!).push(c);
  const rowsSorted = [...byRow.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return rowsSorted
    .map((r) =>
      byRow
        .get(r)!
        .sort((a, b) => a - b)
        .map((c) => cell(r, c))
        .join("\t"),
    )
    .join("\n");
}

/** Índices das colunas cobertas pela seleção, em ordem, para montar o cabeçalho
 *  na cópia com cabeçalho. Pura — testável. */
export function selectionColumns(sel: Selection, cols: number): number[] {
  if (!sel) return [];
  if (sel.kind === "row") return Array.from({ length: cols }, (_, c) => c);
  if (sel.kind === "cell") {
    if (!sel.focus) return [sel.col];
    const [c0, c1] = [Math.min(sel.col, sel.focus.col), Math.max(sel.col, sel.focus.col)];
    return Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i);
  }
  const set = new Set<number>();
  for (const k of sel.keys) set.add(Number(k.split(":")[1]));
  return [...set].sort((a, b) => a - b);
}

export interface CellChange {
  col: string;
  value: string | null;
}

export interface RowUpdate {
  pk: CellChange[];
  set: CellChange[];
}

export interface GridEditing {
  /** Colunas da chave primária da tabela de origem. */
  pk: string[];
  /** Por coluna do resultado: o nome dela na tabela-alvo, ou `null` = só leitura (outra tabela do
   *  JOIN, ou expressão). Ausente = mapa por nome (o resultado inteiro é da tabela). */
  columns?: (string | null)[];
  /** SELECT com JOIN: só UPDATE — sem nova linha nem exclusão (seriam ambíguas). */
  updateOnly?: boolean;
  /** schema.tabela que recebe o UPDATE (mostrado na barra de edição). */
  targetLabel?: string;
  onApply: (updates: RowUpdate[], deletes: CellChange[][], inserts: CellChange[][]) => void;
  onScript: (updates: RowUpdate[], deletes: CellChange[][], inserts: CellChange[][]) => void;
}

export interface FkTarget {
  refTable: string;
  refColumn: string;
}

interface Props {
  resultSet: ResultSet;
  showMenu: (e: React.MouseEvent, items: MenuItem[]) => void;
  onExport: (format: "csv" | "json" | "xlsx" | "sql") => void;
  onCopyAll: () => void;
  editing?: GridEditing;
  /** Streaming ativo: chamado quando o scroll se aproxima do fim. */
  onNearEnd?: () => void;
  /** Coluna → FK: renderiza a célula como link para a linha referenciada. */
  foreignKeys?: Record<string, FkTarget>;
  onNavigateFk?: (target: FkTarget, value: string) => void;
}

function compareValues(a: string | null, b: string | null): number {
  if (a === null) return b === null ? 0 : -1;
  if (b === null) return 1;
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && a.trim() !== "" && b.trim() !== "") {
    return na - nb;
  }
  return a.localeCompare(b);
}

/** Filtro por coluna. Suporta substring (default), operadores >,<,>=,<=,=,!=
 *  (numéricos ou texto) e as palavras NULL / !NULL. */
function matchColFilter(value: string | null, expr: string): boolean {
  const e = expr.trim();
  if (!e) return true;
  const lc = e.toLowerCase();
  if (lc === "null") return value === null;
  if (lc === "!null" || lc === "not null") return value !== null;
  const op = /^(>=|<=|!=|<>|>|<|=)\s*(.*)$/.exec(e);
  if (op) {
    if (value === null) return false;
    const rhs = op[2].trim();
    const nv = Number(value);
    const nr = Number(rhs);
    const numeric =
      !Number.isNaN(nv) && !Number.isNaN(nr) && value.trim() !== "" && rhs !== "";
    const cmp = numeric ? (nv < nr ? -1 : nv > nr ? 1 : 0) : value.localeCompare(rhs);
    switch (op[1]) {
      case ">": return cmp > 0;
      case "<": return cmp < 0;
      case ">=": return cmp >= 0;
      case "<=": return cmp <= 0;
      case "=": return cmp === 0;
      default: return cmp !== 0; // != , <>
    }
  }
  return value !== null && value.toLowerCase().includes(lc);
}

/** Tipo numérico (PG/MySQL) → célula alinhada à direita. */
function isNumericType(typeName?: string): boolean {
  if (!typeName) return false;
  return /^(int|serial|smallint|bigint|mediumint|tinyint|integer|numeric|decimal|real|double|float|money|smallmoney|dec|fixed|int2|int4|int8|float4|float8)/i.test(
    typeName.trim(),
  );
}

/** Grid virtualizado com ordenação, cópia, visualizador de célula e —
 *  quando a PK da tabela de origem é conhecida — edição inline que gera
 *  UPDATE/DELETE. Nada é enviado ao servidor sem "Aplicar". */
export function ResultsGrid({
  resultSet,
  showMenu,
  onExport,
  onCopyAll,
  editing,
  onNearEnd,
  foreignKeys,
  onNavigateFk,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  const [sorts, setSorts] = useState<Array<{ col: number; dir: 1 | -1 }>>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [viewer, setViewer] = useState<{ content: string; columnName: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [colFilters, setColFilters] = useState<Record<number, string>>({});
  const [showColFilters, setShowColFilters] = useState(false);
  const [pending, setPending] = useState<Map<string, string | null>>(new Map());
  const [drafts, setDrafts] = useState<Array<Record<string, string | null>>>([]);
  const tableRef = useRef<HTMLTableElement>(null);
  const [colWidths, setColWidths] = useState<number[] | null>(null);
  const resizingRef = useRef<{ col: number; startX: number; startW: number } | null>(null);
  // Arraste de seleção de células (bloco retangular, estilo planilha).
  const dragSelRef = useRef(false);

  const startColResize = (e: React.MouseEvent, colIdx: number) => {
    e.preventDefault();
    e.stopPropagation();
    let widths = colWidths;
    if (!widths) {
      // Primeira interação: congela as larguras atuais (layout fixo).
      const ths = tableRef.current?.querySelectorAll("thead th");
      if (!ths) return;
      widths = Array.from(ths)
        .slice(1)
        .map((th) => (th as HTMLElement).offsetWidth);
      setColWidths(widths);
    }
    resizingRef.current = { col: colIdx, startX: e.clientX, startW: widths[colIdx] };
    document.body.classList.add("resizing-col");
  };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const r = resizingRef.current;
      if (!r) return;
      e.preventDefault();
      setColWidths((prev) => {
        if (!prev) return prev;
        const next = [...prev];
        next[r.col] = clampColW(r.startW, e.clientX - r.startX);
        return next;
      });
    };
    const up = () => {
      dragSelRef.current = false;
      if (resizingRef.current) {
        resizingRef.current = null;
        document.body.classList.remove("resizing-col");
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);
  const [deleted, setDeleted] = useState<Set<number>>(new Set());
  const [editingCell, setEditingCell] = useState<{ row: number; col: number } | null>(null);
  const [editValue, setEditValue] = useState("");
  const [copiedCell, setCopiedCell] = useState<string | null>(null);
  const [profileCol, setProfileCol] = useState<number | null>(null);
  const [formRow, setFormRow] = useState<number | null>(null);

  const { columns, rows, truncated, affected_rows } = resultSet;

  // Largura pelo conteúdo: recalcula ao mudar o conjunto de colunas (novo resultado);
  // o que o usuário redimensionar sobrevive dentro do mesmo.
  const colSig = colSignature(columns.map((c) => c.name));
  // Streaming: as colunas podem chegar antes das linhas — refaz quando a 1ª leva de linhas chega.
  const hasRows = rows.length > 0;
  useEffect(() => {
    setColWidths(fitColWidths(columns.map((c) => c.name), rows, { types: columns.map((c) => c.type_name) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colSig, hasRows]);

  // Nome de cada coluna do resultado NA TABELA-ALVO (null = só leitura). Sem mapa, o próprio nome.
  const targetCols = useMemo(
    () => columns.map((c, i) => (editing?.columns ? (editing.columns[i] ?? null) : c.name)),
    [editing, columns],
  );
  // Edição exige todas as colunas da PK presentes no result set — casadas pela coluna DA TABELA,
  // não pelo rótulo do resultado (num JOIN, `id` pode vir de outra tabela).
  const pkIndexes = useMemo(() => {
    if (!editing) return null;
    const idx = editing.pk.map((name) => targetCols.findIndex((c) => c !== null && c.toLowerCase() === name.toLowerCase()));
    return idx.some((i) => i < 0) ? null : idx;
  }, [editing, targetCols]);
  const isEditable = pkIndexes !== null && editing !== undefined;
  const pkSet = useMemo(() => new Set(pkIndexes ?? []), [pkIndexes]);
  /** A célula desta coluna pode ser editada (é da tabela-alvo). */
  const colEditable = (ci: number) => isEditable && targetCols[ci] !== null;
  const canInsertDelete = isEditable && !editing?.updateOnly;

  // Colunas booleanas → renderizadas como checkbox (leitura).
  const boolCols = useMemo(() => {
    const s = new Set<number>();
    columns.forEach((c, i) => {
      if (/bool/i.test(c.type_name || "")) s.add(i);
    });
    return s;
  }, [columns]);

  // Colunas numéricas → alinhadas à direita (usa o tipo agora disponível).
  const numericCols = useMemo(() => {
    const s = new Set<number>();
    columns.forEach((c, i) => {
      // Sem tipo do driver: infere pelos valores (ex.: SQLite em expressões).
      if (isNumericType(c.type_name) || (!c.type_name?.trim() && looksNumeric(rows, i))) s.add(i);
    });
    return s;
  }, [columns, rows]);

  const activeColFilters = useMemo(
    () => Object.entries(colFilters).filter(([, e]) => e.trim() !== ""),
    [colFilters],
  );

  const order = useMemo(() => {
    let idx = rows.map((_, i) => i);
    const f = filter.trim().toLowerCase();
    if (f) {
      idx = idx.filter((i) =>
        rows[i].some((v) => v !== null && v.toLowerCase().includes(f)),
      );
    }
    if (activeColFilters.length) {
      idx = idx.filter((i) =>
        activeColFilters.every(([c, e]) => matchColFilter(rows[i][Number(c)], e)),
      );
    }
    if (sorts.length) {
      idx.sort((a, b) => {
        for (const s of sorts) {
          const c = s.dir * compareValues(rows[a][s.col], rows[b][s.col]);
          if (c !== 0) return c;
        }
        return 0;
      });
    }
    return idx;
  }, [rows, sorts, filter, activeColFilters]);

  // Agregação da coluna da célula selecionada (contagem sempre; numéricos
  // ganham soma/média/mín/máx) sobre as linhas visíveis (filtradas).
  const aggregate = useMemo(() => {
    if (selection?.kind !== "cell") return null;
    const col = selection.col;
    let count = 0;
    let numCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const i of order) {
      const v = rows[i][col];
      if (v === null || v === "") continue;
      count++;
      const n = Number(v);
      if (!Number.isNaN(n) && v.trim() !== "") {
        numCount++;
        sum += n;
        if (n < min) min = n;
        if (n > max) max = n;
      }
    }
    return { column: columns[col]?.name ?? "", count, numCount, sum, min, max };
  }, [selection, order, rows, columns]);

  const fmt = (n: number) =>
    Number.isInteger(n) ? fmtNumber(n) : fmtNumber(n, { maximumFractionDigits: 4 });

  // Perfil da coluna: distribuição, nulos, distintos, min/máx e top valores.
  const profile = useMemo(() => {
    if (profileCol === null) return null;
    const col = profileCol;
    const freq = new Map<string, number>();
    let total = 0;
    let nulls = 0;
    let numCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const i of order) {
      total++;
      const v = rows[i][col];
      if (v === null) {
        nulls++;
        continue;
      }
      freq.set(v, (freq.get(v) ?? 0) + 1);
      const n = Number(v);
      if (!Number.isNaN(n) && v.trim() !== "") {
        numCount++;
        sum += n;
        if (n < min) min = n;
        if (n > max) max = n;
      }
    }
    const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    return {
      name: columns[col]?.name ?? "",
      type: columns[col]?.type_name ?? "",
      total,
      nonNull: total - nulls,
      nulls,
      nullPct: total ? (nulls / total) * 100 : 0,
      distinct: freq.size,
      numeric: numCount > 0,
      min,
      max,
      avg: numCount ? sum / numCount : 0,
      top,
    };
  }, [profileCol, order, rows, columns]);

  if (columns.length === 0) {
    return (
      <div className="grid-message">
        {affected_rows != null
          ? `${t("grid.done")} ${tn("results.affectedRows", affected_rows)}.`
          : t("grid.done")}
      </div>
    );
  }

  // Clique: ordena só por esta coluna (asc → desc → nada).
  // Shift+clique: acrescenta/alterna como ordenação secundária (multi-sort).
  const toggleSort = (col: number, additive: boolean) => {
    setSorts((prev) => {
      const existing = prev.find((s) => s.col === col);
      if (!additive) {
        if (!existing) return [{ col, dir: 1 }];
        if (existing.dir === 1) return [{ col, dir: -1 }];
        return [];
      }
      if (!existing) return [...prev, { col, dir: 1 }];
      if (existing.dir === 1) return prev.map((s) => (s.col === col ? { col, dir: -1 } : s));
      return prev.filter((s) => s.col !== col);
    });
  };

  const cellValue = (row: number, col: number): string | null => {
    const p = pending.get(`${row}:${col}`);
    return p !== undefined ? p : rows[row][col];
  };

  // Uma célula pertence à seleção? (única, faixa retangular ou conjunto aditivo)
  const isCellSelected = (rowIdx: number, ci: number): boolean => {
    if (!selection) return false;
    if (selection.kind === "cell") {
      if (!selection.focus) return selection.row === rowIdx && selection.col === ci;
      const aVi = order.indexOf(selection.row);
      const fVi = order.indexOf(selection.focus.row);
      const vi = order.indexOf(rowIdx);
      const inRows = vi >= Math.min(aVi, fVi) && vi <= Math.max(aVi, fVi);
      const inCols =
        ci >= Math.min(selection.col, selection.focus.col) &&
        ci <= Math.max(selection.col, selection.focus.col);
      return inRows && inCols;
    }
    if (selection.kind === "cells") return selection.keys.has(cellKey(rowIdx, ci));
    return false;
  };

  const copySelection = (withHeader = false) => {
    if (!selection) return;
    const tsv = selectionToTsv(selection, order, columns.length, cellValue);
    if (!withHeader) {
      void navigator.clipboard.writeText(tsv);
      return;
    }
    const header = selectionColumns(selection, columns.length)
      .map((c) => columns[c]?.name ?? "")
      .join("\t");
    void navigator.clipboard.writeText(header + "\n" + tsv);
  };

  const copyRow = (rowIdx: number, withHeader: boolean) => {
    const line = rows[rowIdx].map((v) => v ?? "").join("\t");
    const text = withHeader
      ? columns.map((c) => c.name).join("\t") + "\n" + line
      : line;
    void navigator.clipboard.writeText(text);
  };

  const openViewer = (rowIdx: number, colIdx: number) => {
    const value = cellValue(rowIdx, colIdx);
    setViewer({
      content: value === null ? "NULL" : value,
      columnName: columns[colIdx]?.name ?? "",
    });
  };

  const startEdit = (rowIdx: number, colIdx: number) => {
    if (!colEditable(colIdx)) return openViewer(rowIdx, colIdx);
    const v = cellValue(rowIdx, colIdx);
    setEditingCell({ row: rowIdx, col: colIdx });
    setEditValue(v === null ? "NULL" : v);
  };

  const commitEdit = () => {
    if (!editingCell) return;
    const original = rows[editingCell.row][editingCell.col];
    const newValue: string | null = editValue === "NULL" ? null : editValue;
    if (newValue !== original) snapshot();
    setPending((prev) => {
      const next = new Map(prev);
      const key = `${editingCell.row}:${editingCell.col}`;
      if (newValue === original) next.delete(key);
      else next.set(key, newValue);
      return next;
    });
    setEditingCell(null);
  };

  /** Atualiza uma célula pela pending map (usado pelo formulário de linha). */
  const updateCell = (row: number, col: number, value: string | null) => {
    if (!colEditable(col)) return;
    const original = rows[row][col];
    setPending((prev) => {
      const next = new Map(prev);
      const key = `${row}:${col}`;
      if (value === original) next.delete(key);
      else next.set(key, value);
      return next;
    });
  };

  /* ---- edição em massa (seleção, colar de planilha, desfazer) ---- */

  // Pilha de desfazer: snapshot do estado de edição antes de cada mudança.
  const undoStack = useRef<
    Array<{
      pending: Map<string, string | null>;
      deleted: Set<number>;
      drafts: Array<Record<string, string | null>>;
    }>
  >([]);
  const snapshot = () => {
    undoStack.current.push({
      pending: new Map(pending),
      deleted: new Set(deleted),
      drafts: drafts.map((d) => ({ ...d })),
    });
    if (undoStack.current.length > 100) undoStack.current.shift();
  };
  const undo = () => {
    const s = undoStack.current.pop();
    if (!s) return;
    setPending(s.pending);
    setDeleted(s.deleted);
    setDrafts(s.drafts);
    setEditingCell(null);
  };

  /** Todas as células (row,col) da seleção atual — para operações em massa. */
  const selectedCells = (): Array<{ row: number; col: number }> => {
    const out: Array<{ row: number; col: number }> = [];
    if (!selection) return out;
    if (selection.kind === "cell") {
      if (!selection.focus) return [{ row: selection.row, col: selection.col }];
      const aVi = order.indexOf(selection.row);
      const fVi = order.indexOf(selection.focus.row);
      const [c0, c1] = [
        Math.min(selection.col, selection.focus.col),
        Math.max(selection.col, selection.focus.col),
      ];
      for (let vi = Math.min(aVi, fVi); vi <= Math.max(aVi, fVi); vi++) {
        for (let c = c0; c <= c1; c++) out.push({ row: order[vi], col: c });
      }
    } else if (selection.kind === "cells") {
      for (const key of selection.keys) {
        const [r, c] = key.split(":").map(Number);
        out.push({ row: r, col: c });
      }
    }
    return out;
  };

  /** Define o mesmo valor em todas as células da seleção (NULL/vazio/valor). */
  const setSelectionValue = (value: string | null) => {
    if (!isEditable) return;
    const cells = selectedCells().filter((c) => c.col < columns.length && colEditable(c.col));
    if (cells.length === 0) return;
    snapshot();
    setPending((prev) => {
      const next = new Map(prev);
      for (const { row, col } of cells) {
        const key = cellKey(row, col);
        if (value === rows[row][col]) next.delete(key);
        else next.set(key, value);
      }
      return next;
    });
  };

  /** Cola um bloco TSV (Excel/Sheets) a partir da célula-âncora, célula a
   *  célula, como edições pendentes (UPDATE em lote). */
  const handlePaste = (e: React.ClipboardEvent) => {
    if (!isEditable || editingCell) return;
    const text = e.clipboardData.getData("text");
    if (!text) return;
    let anchorVi: number | null = null;
    let anchorCol: number | null = null;
    if (selection?.kind === "cell") {
      const aVi = order.indexOf(selection.row);
      const fVi = selection.focus ? order.indexOf(selection.focus.row) : aVi;
      anchorVi = Math.min(aVi, fVi);
      anchorCol = selection.focus
        ? Math.min(selection.col, selection.focus.col)
        : selection.col;
    } else if (selection?.kind === "cells") {
      anchorVi = order.indexOf(selection.anchor.row);
      anchorCol = selection.anchor.col;
    }
    if (anchorVi === null || anchorCol === null || anchorVi < 0) return;
    e.preventDefault();
    const grid = text
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => line.split("\t"));
    snapshot();
    setPending((prev) => {
      const next = new Map(prev);
      for (let r = 0; r < grid.length; r++) {
        const vi = anchorVi! + r;
        if (vi >= order.length) break; // além das linhas existentes: ignora (v1)
        const actualRow = order[vi];
        for (let c = 0; c < grid[r].length; c++) {
          const col = anchorCol! + c;
          if (col >= columns.length || !colEditable(col)) continue;
          const value = grid[r][c];
          const key = cellKey(actualRow, col);
          if (value === rows[actualRow][col]) next.delete(key);
          else next.set(key, value);
        }
      }
      return next;
    });
  };

  const collectChanges = (): {
    updates: RowUpdate[];
    deletes: CellChange[][];
    inserts: CellChange[][];
  } => {
    const pkOf = (row: number): CellChange[] =>
      (pkIndexes ?? []).map((i) => ({ col: targetCols[i]!, value: rows[row][i] }));

    const byRow = new Map<number, CellChange[]>();
    for (const [key, value] of pending) {
      const [r, c] = key.split(":").map(Number);
      if (deleted.has(r)) continue; // linha excluída: UPDATE seria inútil
      const col = targetCols[c];
      if (col === null) continue; // coluna de outra tabela: nunca entra no SET
      if (!byRow.has(r)) byRow.set(r, []);
      byRow.get(r)!.push({ col, value });
    }
    const inserts = drafts.map((d) =>
      columns
        .map((c) => ({ col: c.name, value: d[c.name] ?? null }))
        // omite colunas deixadas em branco → usam o default do servidor
        .filter((cc) => cc.value !== null),
    );
    return {
      updates: [...byRow.entries()].map(([r, set]) => ({ pk: pkOf(r), set })),
      deletes: [...deleted].map(pkOf),
      inserts,
    };
  };

  const pendingCount = pending.size + deleted.size + drafts.length;
  const discard = () => {
    setPending(new Map());
    setDeleted(new Set());
    setDrafts([]);
    setEditingCell(null);
  };

  const cellMenu = (rowIdx: number, colIdx: number): MenuItem[] => {
    const items: MenuItem[] = [
      { label: t("grid.menu.viewRow"), onClick: () => setFormRow(rowIdx) },
      { label: t("grid.menu.viewCell"), onClick: () => openViewer(rowIdx, colIdx) },
    ];
    const multiSelForFill =
      (selection?.kind === "cell" && selection.focus) || selection?.kind === "cells";
    if (isEditable) {
      if (colEditable(colIdx)) items.push({ label: t("grid.menu.editCell"), onClick: () => startEdit(rowIdx, colIdx) });
      if (multiSelForFill) {
        items.push({
          label: t("grid.menu.fillSelection"),
          onClick: () => setSelectionValue(cellValue(rowIdx, colIdx)),
        });
      }
      items.push({ label: t("grid.menu.setNull"), onClick: () => setSelectionValue(null) });
      items.push({ label: t("grid.menu.clearSelection"), onClick: () => setSelectionValue("") });
      if (canInsertDelete) items.push({
        label: t(deleted.has(rowIdx) ? "grid.menu.unmarkDelete" : "grid.menu.markDelete"),
        danger: !deleted.has(rowIdx),
        onClick: () => {
          snapshot();
          setDeleted((prev) => {
            const next = new Set(prev);
            next.has(rowIdx) ? next.delete(rowIdx) : next.add(rowIdx);
            return next;
          });
        },
      });
    }
    const multiSel =
      (selection?.kind === "cell" && selection.focus) || selection?.kind === "cells";
    items.push(
      { separator: true },
      ...(multiSel
        ? [
            { label: t("grid.menu.copySelection"), onClick: () => copySelection(false) },
            { label: t("grid.menu.copySelectionHeader"), onClick: () => copySelection(true) },
          ]
        : []),
      {
        label: t("grid.menu.copyCell"),
        onClick: () => {
          const v = cellValue(rowIdx, colIdx);
          void navigator.clipboard.writeText(v === null ? "" : v);
        },
      },
      { label: t("grid.menu.copyRow"), onClick: () => copyRow(rowIdx, false) },
      { label: t("grid.menu.copyRowHeader"), onClick: () => copyRow(rowIdx, true) },
      { separator: true },
      { label: t("results.copyAllTsv"), onClick: onCopyAll },
      { label: t("results.exportCsv"), onClick: () => onExport("csv") },
      { label: t("results.exportXlsx"), onClick: () => onExport("xlsx") },
      { label: t("results.exportJson"), onClick: () => onExport("json") },
      { label: t("results.exportInserts"), onClick: () => onExport("sql") },
    );
    return items;
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportH / ROW_HEIGHT) + OVERSCAN * 2;
  const last = Math.min(order.length, first + visibleCount);

  return (
    <div className="grid-wrap">
      <div className="grid-filterbar">
        <input
          value={filter}
          placeholder={t("grid.filterPlaceholder")}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button
          className={showColFilters || activeColFilters.length ? "chip active" : "chip"}
          title={t("grid.colFiltersHint")}
          onClick={() => setShowColFilters((v) => !v)}
        >
          {t("grid.colFilters")}{activeColFilters.length ? ` (${activeColFilters.length})` : ""}
        </button>
        {(activeColFilters.length > 0 || sorts.length > 0) && (
          <button
            className="chip"
            title={t("grid.clearFiltersHint")}
            onClick={() => {
              setColFilters({});
              setSorts([]);
            }}
          >
            {t("grid.clear")}
          </button>
        )}
        <span className="col-type">
          {filter.trim() || activeColFilters.length
            ? t("grid.rowsFiltered", { shown: fmtNumber(order.length), rows: tn("results.rows", rows.length) })
            : tn("results.rows", rows.length)}
        </span>
      </div>
      {isEditable && editing?.updateOnly && (
        <div className="edit-toolbar dim">{t("grid.editingTarget", { table: editing.targetLabel ?? "" })}</div>
      )}
      {canInsertDelete && (
        <div className="edit-toolbar">
          <button
            onClick={() => {
              snapshot();
              setDrafts((prev) => [...prev, {}]);
            }}
            title={t("grid.newRowHint")}
          >
            {t("grid.newRow")}
          </button>
        </div>
      )}
      {pendingCount > 0 && (
        <div className="edit-bar">
          <span>
            {[
              pending.size > 0 && tn("grid.changedCells", pending.size),
              drafts.length > 0 && tn("grid.newRows", drafts.length),
              deleted.size > 0 && t("grid.toDelete", { count: fmtNumber(deleted.size) }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <div className="results-actions">
            <button
              className="primary"
              onClick={() => {
                const { updates, deletes, inserts } = collectChanges();
                editing?.onApply(updates, deletes, inserts);
              }}
            >
              {t("grid.apply")}
            </button>
            <button
              onClick={() => {
                const { updates, deletes, inserts } = collectChanges();
                editing?.onScript(updates, deletes, inserts);
              }}
              title={t("grid.scriptHint")}
            >
              {t("grid.script")}
            </button>
            <button onClick={discard}>{t("grid.discard")}</button>
          </div>
        </div>
      )}
      <div
        className="grid-scroll"
        ref={containerRef}
        tabIndex={0}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
            e.preventDefault();
            copySelection(e.shiftKey); // ⌘⇧C copia com cabeçalho
            return;
          }
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !editingCell) {
            e.preventDefault();
            undo();
            return;
          }
          if (isEditable && !editingCell && (e.key === "Delete" || e.key === "Backspace")) {
            e.preventDefault();
            setSelectionValue(null);
            return;
          }
          if (editingCell) return;
          const step: Record<string, [number, number]> = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
          };
          const d = step[e.key];
          if (d) {
            e.preventDefault();
            const cur = selection?.kind === "cell" ? selection : null;
            // Com Shift move o FOCO (estende a faixa); senão move a âncora.
            const from = e.shiftKey ? (cur?.focus ?? cur) : cur;
            let vi = from ? order.indexOf(from.row) : -1;
            if (vi < 0) vi = 0;
            const ci = from ? from.col : 0;
            const nvi = Math.min(order.length - 1, Math.max(0, vi + d[0]));
            const nci = Math.min(columns.length - 1, Math.max(0, ci + d[1]));
            const newRow = order[nvi];
            if (newRow === undefined) return;
            if (e.shiftKey && cur) {
              setSelection({
                kind: "cell",
                row: cur.row,
                col: cur.col,
                focus: { row: newRow, col: nci },
              });
            } else {
              setSelection({ kind: "cell", row: newRow, col: nci });
            }
            // mantém a célula visível dentro do scroll virtualizado
            const el = containerRef.current;
            if (el) {
              const y = (drafts.length + nvi) * ROW_HEIGHT;
              const headH = ROW_HEIGHT * (showColFilters ? 2 : 1);
              if (y < el.scrollTop + headH) el.scrollTop = y - headH;
              else if (y + ROW_HEIGHT > el.scrollTop + el.clientHeight)
                el.scrollTop = y + ROW_HEIGHT - el.clientHeight;
              // …e na horizontal: com muitas colunas, → saía da tela sem a grade acompanhar.
              if (colWidths) {
                const x = scrollLeftToReveal(colWidths, nci, el.scrollLeft, el.clientWidth);
                if (x !== null) el.scrollLeft = x;
              }
            }
            return;
          }
          if (e.key === "Enter" && selection?.kind === "cell") {
            e.preventDefault();
            if (isEditable) startEdit(selection.row, selection.col);
            else openViewer(selection.row, selection.col);
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          setViewportH(el.clientHeight);
          if (onNearEnd && el.scrollTop + el.clientHeight >= el.scrollHeight - ROW_HEIGHT * 40) {
            onNearEnd();
          }
        }}
      >
        <table
          className="grid-table"
          ref={tableRef}
          // Largura FIXA em px (52 da coluna «#» + soma das colunas). Sem isso o
          // CSS `width: max-content` recalcula pela linha visível e, com a
          // virtualização, as colunas "pulavam" a cada scroll. Fixando a largura,
          // o `table-layout: fixed` respeita o colgroup e só o arraste muda a coluna.
          style={
            colWidths
              ? (() => {
                  const w = 52 + colWidths.reduce((a, b) => a + b, 0);
                  return { tableLayout: "fixed" as const, width: w, minWidth: w, maxWidth: w };
                })()
              : undefined
          }
        >
          {colWidths && (
            <colgroup>
              <col style={{ width: 52 }} />
              {colWidths.map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              <th className="grid-rownum">#</th>
              {columns.map((c, i) => {
                const si = sorts.findIndex((s) => s.col === i);
                const s = si >= 0 ? sorts[si] : null;
                return (
                  <th
                    key={i}
                    title={
                      isEditable && targetCols[i] === null
                        ? t("grid.readOnlyCol", { table: editing?.targetLabel ?? "" })
                        : `${c.type_name || ""} — ${t("grid.headerHint")}`
                    }
                    className={isEditable && targetCols[i] === null ? "sortable col-readonly" : "sortable"}
                    onClick={(e) => toggleSort(i, e.shiftKey)}
                    onContextMenu={(e) =>
                      showMenu(e, [
                        { label: t("grid.menu.profile"), onClick: () => setProfileCol(i) },
                        { separator: true },
                        { label: t("grid.menu.sortAsc"), onClick: () => setSorts([{ col: i, dir: 1 }]) },
                        { label: t("grid.menu.sortDesc"), onClick: () => setSorts([{ col: i, dir: -1 }]) },
                      ])
                    }
                  >
                    {c.name}
                    {pkSet.has(i) && <span className="pk-badge"><KeyLineIcon size={11} /></span>}
                    {s && (
                      <span className="sort-arrow">
                        {s.dir === 1 ? " ▲" : " ▼"}
                        {sorts.length > 1 && <sub className="sort-order">{si + 1}</sub>}
                      </span>
                    )}
                    {c.type_name && <span className="col-type"> {c.type_name}</span>}
                    <span
                      className="col-resize"
                      onMouseDown={(e) => startColResize(e, i)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </th>
                );
              })}
            </tr>
            {showColFilters && (
              <tr className="col-filter-row">
                <th className="grid-rownum" />
                {columns.map((_c, i) => (
                  <th key={i}>
                    <input
                      value={colFilters[i] ?? ""}
                      placeholder={t("grid.colFilterPlaceholder")}
                      title={t("grid.colFilterHint")}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        setColFilters((prev) => ({ ...prev, [i]: e.target.value }))
                      }
                    />
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {drafts.map((draft, di) => (
              <tr key={`draft-${di}`} className="row-draft">
                <td
                  className="grid-rownum"
                  title={t("grid.removeNewRow")}
                  onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== di))}
                >
                  <CloseIcon />
                </td>
                {columns.map((c, ci) => (
                  <td key={ci}>
                    <input
                      className="cell-input"
                      value={draft[c.name] ?? ""}
                      placeholder="(default)"
                      title={t("grid.insertCellHint")}
                      onChange={(e) =>
                        setDrafts((prev) =>
                          prev.map((d, i) =>
                            i === di
                              ? { ...d, [c.name]: e.target.value === "" ? null : e.target.value }
                              : d,
                          ),
                        )
                      }
                    />
                  </td>
                ))}
              </tr>
            ))}
            {first > 0 && <tr style={{ height: first * ROW_HEIGHT }} aria-hidden />}
            {order.slice(first, last).map((rowIdx, vi) => {
              const row = rows[rowIdx];
              const rowSelected = selection?.kind === "row" && selection.row === rowIdx;
              const rowDeleted = deleted.has(rowIdx);
              return (
                <tr
                  key={rowIdx}
                  className={
                    [rowSelected ? "row-selected" : "", rowDeleted ? "row-deleted" : ""]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  <td
                    className="grid-rownum selectable"
                    title={t("grid.rowHeaderHint")}
                    onClick={() => setSelection({ kind: "row", row: rowIdx })}
                    onContextMenu={(e) => {
                      setSelection({ kind: "row", row: rowIdx });
                      showMenu(e, cellMenu(rowIdx, 0));
                    }}
                  >
                    {first + vi + 1}
                  </td>
                  {row.map((_, ci) => {
                    const isSelected = isCellSelected(rowIdx, ci);
                    const isEditing =
                      editingCell?.row === rowIdx && editingCell.col === ci;
                    const edited = pending.has(`${rowIdx}:${ci}`);
                    const cell = cellValue(rowIdx, ci);
                    const fk = foreignKeys?.[columns[ci].name];
                    return (
                      <td
                        key={ci}
                        className={[
                          cell === null ? "cell-null" : "",
                          isSelected ? "cell-selected" : "",
                          edited ? "cell-edited" : "",
                          numericCols.has(ci) ? "cell-num" : "",
                          isEditable && targetCols[ci] === null ? "col-readonly" : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return; // só botão esquerdo seleciona
                          containerRef.current?.focus();
                          if (e.shiftKey && selection?.kind === "cell") {
                            // Shift+clique: faixa retangular da âncora até aqui.
                            setSelection({
                              kind: "cell",
                              row: selection.row,
                              col: selection.col,
                              focus: { row: rowIdx, col: ci },
                            });
                          } else if (e.metaKey || e.ctrlKey) {
                            // ⌘/Ctrl+clique: adiciona/remove a célula do conjunto.
                            setSelection((prev) => {
                              const keys =
                                prev?.kind === "cells"
                                  ? new Set(prev.keys)
                                  : prev?.kind === "cell" && !prev.focus
                                    ? new Set([cellKey(prev.row, prev.col)])
                                    : new Set<string>();
                              const k = cellKey(rowIdx, ci);
                              if (keys.has(k)) keys.delete(k);
                              else keys.add(k);
                              return { kind: "cells", anchor: { row: rowIdx, col: ci }, keys };
                            });
                          } else {
                            // Clique/arraste: âncora aqui; arrastar estende o bloco.
                            setSelection({ kind: "cell", row: rowIdx, col: ci });
                            dragSelRef.current = true;
                            e.preventDefault(); // impede a seleção de TEXTO ao arrastar
                          }
                        }}
                        onMouseEnter={() => {
                          if (!dragSelRef.current) return;
                          setSelection((prev) =>
                            prev?.kind === "cell"
                              ? { kind: "cell", row: prev.row, col: prev.col, focus: { row: rowIdx, col: ci } }
                              : prev,
                          );
                        }}
                        onDoubleClick={() =>
                          isEditable ? startEdit(rowIdx, ci) : openViewer(rowIdx, ci)
                        }
                        onContextMenu={(e) => {
                          // preserva a seleção múltipla se o clique cair dentro dela
                          if (!isCellSelected(rowIdx, ci))
                            setSelection({ kind: "cell", row: rowIdx, col: ci });
                          showMenu(e, cellMenu(rowIdx, ci));
                        }}
                      >
                        {isEditing ? (
                          <input
                            className="cell-input"
                            autoFocus
                            value={editValue}
                            title={t("grid.nullHint")}
                            onChange={(e) => setEditValue(e.target.value)}
                            onBlur={commitEdit}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitEdit();
                              if (e.key === "Escape") setEditingCell(null);
                            }}
                          />
                        ) : cell === null ? (
                          "NULL"
                        ) : boolCols.has(ci) ? (
                          <input
                            type="checkbox"
                            className="cell-bool"
                            checked={/^(t|true|1|yes)$/i.test(cell)}
                            readOnly
                            tabIndex={-1}
                          />
                        ) : fk && onNavigateFk ? (
                          <span className="fk-cell">
                            {cell}
                            <button
                              className="fk-jump"
                              title={t("grid.fkJump", { target: `${fk.refTable}.${fk.refColumn}`, value: String(cell) })}
                              aria-label={t("grid.fkJump", { target: `${fk.refTable}.${fk.refColumn}`, value: String(cell) })}
                              onClick={(e) => {
                                e.stopPropagation();
                                onNavigateFk(fk, cell);
                              }}
                            >
                              <ArrowOutIcon />
                            </button>
                          </span>
                        ) : (
                          cell
                        )}
                        {isSelected && !isEditing && cell !== null && (
                          <button
                            className="cell-copy"
                            title={t("grid.copyValue")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigator.clipboard.writeText(cell);
                              setCopiedCell(`${rowIdx}:${ci}`);
                              setTimeout(() => setCopiedCell(null), 900);
                            }}
                          >
                            {copiedCell === `${rowIdx}:${ci}` ? <CheckIcon /> : <CopyIcon />}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {last < order.length && (
              <tr style={{ height: (order.length - last) * ROW_HEIGHT }} aria-hidden />
            )}
            {order.length === 0 && drafts.length === 0 && (
              // Tabela/consulta sem linhas: mantém as COLUNAS visíveis (cabeçalho) e
              // sinaliza o vazio, em vez de deixar o corpo em branco (parecia quebrado).
              <tr className="grid-empty-row">
                <td className="grid-rownum" />
                <td colSpan={columns.length} className="grid-empty-cell">
                  {t("grid.noRows")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {aggregate && aggregate.count > 0 && (
        <div className="grid-agg">
          <b>{aggregate.column}</b>
          <span>{t("grid.agg.count")} {fmtNumber(aggregate.count)}</span>
          {aggregate.numCount > 0 && (
            <>
              <span>{t("grid.agg.sum")} {fmt(aggregate.sum)}</span>
              <span>{t("grid.agg.avg")} {fmt(aggregate.sum / aggregate.numCount)}</span>
              <span>{t("grid.agg.min")} {fmt(aggregate.min)}</span>
              <span>{t("grid.agg.max")} {fmt(aggregate.max)}</span>
            </>
          )}
        </div>
      )}
      {truncated && (
        <div className="grid-truncated">
          {t("grid.truncated")}
        </div>
      )}
      {onNearEnd && (
        <div className="grid-streaming">
          {t("grid.streaming")}
        </div>
      )}
      {viewer && (
        <CellViewer
          content={viewer.content}
          columnName={viewer.columnName}
          onClose={() => setViewer(null)}
        />
      )}
      {profile && (
        <div className="col-profile">
          <div className="cp-head">
            <b>{profile.name}</b>
            <span className="col-type">{profile.type}</span>
            <button className="cp-close" onClick={() => setProfileCol(null)} title={t("common.close")}>
              <CloseIcon />
            </button>
          </div>
          <div className="cp-stats">
            <div><span>{t("grid.profile.rows")}</span><b>{fmtNumber(profile.total)}</b></div>
            <div><span>{t("grid.profile.filled")}</span><b>{fmtNumber(profile.nonNull)}</b></div>
            <div><span>{t("grid.profile.nulls")}</span><b>{fmtNumber(profile.nulls)} · {fmtNumber(profile.nullPct, { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%</b></div>
            <div><span>{t("grid.profile.distinct")}</span><b>{fmtNumber(profile.distinct)}</b></div>
            {profile.numeric && (
              <>
                <div><span>{t("grid.profile.min")}</span><b>{fmt(profile.min)}</b></div>
                <div><span>{t("grid.profile.max")}</span><b>{fmt(profile.max)}</b></div>
                <div><span>{t("grid.profile.avg")}</span><b>{fmt(profile.avg)}</b></div>
              </>
            )}
          </div>
          {profile.top.length > 0 && (
            <div className="cp-top">
              <div className="cp-top-h">{t("grid.profile.top")}</div>
              {profile.top.map(([val, n]) => {
                const pct = profile.nonNull ? (n / profile.nonNull) * 100 : 0;
                return (
                  <div className="cp-bar-row" key={val}>
                    <span className="cp-val" title={val}>{val || t("grid.empty")}</span>
                    <span className="cp-bar-track">
                      <span className="cp-bar-fill" style={{ width: `${pct}%` }} />
                    </span>
                    <span className="cp-count">{fmtNumber(n)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {formRow !== null && (
        <div className="modal-backdrop" onMouseDown={() => setFormRow(null)}>
          <div className="modal form-modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
            <div className="form-head">
              <b>{t("grid.form.row", { n: order.indexOf(formRow) + 1 })}</b>
              <span className="col-type">
                {t(isEditable ? "grid.form.editable" : "grid.form.readOnly")}
              </span>
              <button className="cp-close" onClick={() => setFormRow(null)}>
                <CloseIcon />
              </button>
            </div>
            <div className="form-fields">
              {columns.map((c, ci) => {
                const v = cellValue(formRow, ci);
                const isPk = pkSet.has(ci);
                const edited = pending.has(`${formRow}:${ci}`);
                return (
                  <div className={`form-field ${edited ? "edited" : ""}`} key={ci}>
                    <span className="ff-name">
                      {c.name}
                      {isPk && <span className="pk-badge"><KeyLineIcon size={11} /></span>}
                      <i>{c.type_name}</i>
                    </span>
                    {colEditable(ci) && !isPk ? (
                      <input
                        className="ff-input"
                        value={v ?? "NULL"}
                        title={t("grid.nullHint")}
                        onChange={(e) =>
                          updateCell(formRow, ci, e.target.value === "NULL" ? null : e.target.value)
                        }
                      />
                    ) : (
                      <div className={`ff-value ${v === null ? "cell-null" : ""}`}>
                        {v === null ? "NULL" : v}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
