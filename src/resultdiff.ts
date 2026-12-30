// Diff alinhado lado-a-lado: duas listas de linhas
// viram linhas pareadas — iguais, modificadas (com realce de caractere), só-A
// (removida) e só-B (adicionada). Puro e testável; usado no modo Diff.

export interface Span {
  text: string;
  changed: boolean;
}

export type RowKind = "eq" | "mod" | "del" | "add";

export interface DiffRow {
  kind: RowKind;
  /** Nº de linha (1-based) em A/B, ou null quando é preenchimento (filler). */
  lnA: number | null;
  lnB: number | null;
  a: Span[];
  b: Span[];
}

/** Chave de comparação de uma linha (com opção de ignorar espaços). */
function key(line: string, ignoreWs: boolean): string {
  return ignoreWs ? line.replace(/\s+/g, " ").trim() : line;
}

type Op = { t: "eq" | "del" | "ins"; ia?: number; ib?: number };

/** LCS de linhas → sequência de ops eq/del/ins (índices em A e B). */
function lineOps(a: string[], b: string[], ignoreWs: boolean): Op[] {
  const x = a.map((l) => key(l, ignoreWs));
  const y = b.map((l) => key(l, ignoreWs));
  const n = x.length;
  const m = y.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) ops.push({ t: "eq", ia: i++, ib: j++ });
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) ops.push({ t: "del", ia: i++ });
    else ops.push({ t: "ins", ib: j++ });
  }
  while (i < n) ops.push({ t: "del", ia: i++ });
  while (j < m) ops.push({ t: "ins", ib: j++ });
  return ops;
}

const MAX_CHARDIFF = 600; // acima disso, marca a linha toda (evita O(n·m) caro)

/** Diff de caracteres (LCS) entre duas strings → spans de cada lado. */
export function charSpans(a: string, b: string): [Span[], Span[]] {
  if (a.length + b.length > MAX_CHARDIFF) {
    return [[{ text: a, changed: true }], [{ text: b, changed: true }]];
  }
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const sa: Span[] = [];
  const sb: Span[] = [];
  const push = (arr: Span[], text: string, changed: boolean) => {
    if (!text) return;
    const last = arr[arr.length - 1];
    if (last && last.changed === changed) last.text += text;
    else arr.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push(sa, a[i], false);
      push(sb, b[j], false);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push(sa, a[i++], true);
    } else {
      push(sb, b[j++], true);
    }
  }
  while (i < n) push(sa, a[i++], true);
  while (j < m) push(sb, b[j++], true);
  return [sa, sb];
}

const plain = (t: string): Span[] => [{ text: t, changed: false }];

/** Alinha A e B em linhas pareadas para o diff lado a lado. */
export function alignedDiff(
  aLines: string[],
  bLines: string[],
  opts?: { ignoreWs?: boolean },
): DiffRow[] {
  const ignoreWs = opts?.ignoreWs ?? false;
  const ops = lineOps(aLines, bLines, ignoreWs);
  const rows: DiffRow[] = [];
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    if (op.t === "eq") {
      rows.push({ kind: "eq", lnA: op.ia! + 1, lnB: op.ib! + 1, a: plain(aLines[op.ia!]), b: plain(bLines[op.ib!]) });
      continue;
    }
    // Junta um "run" de del seguido de um run de ins → pares modificados.
    const dels: Op[] = [];
    const ins: Op[] = [];
    while (k < ops.length && ops[k].t === "del") dels.push(ops[k++]);
    while (k < ops.length && ops[k].t === "ins") ins.push(ops[k++]);
    k--;
    const max = Math.max(dels.length, ins.length);
    for (let r = 0; r < max; r++) {
      const d = dels[r];
      const ic = ins[r];
      if (d && ic) {
        const [sa, sb] = charSpans(aLines[d.ia!], bLines[ic.ib!]);
        rows.push({ kind: "mod", lnA: d.ia! + 1, lnB: ic.ib! + 1, a: sa, b: sb });
      } else if (d) {
        rows.push({ kind: "del", lnA: d.ia! + 1, lnB: null, a: plain(aLines[d.ia!]), b: [] });
      } else {
        rows.push({ kind: "add", lnA: null, lnB: ic.ib! + 1, a: [], b: plain(bLines[ic.ib!]) });
      }
    }
  }
  return rows;
}

/** Resumo +adicionadas / −removidas / ~modificadas. */
export function diffCounts(rows: DiffRow[]): { add: number; del: number; mod: number } {
  let add = 0;
  let del = 0;
  let mod = 0;
  for (const r of rows) {
    if (r.kind === "add") add++;
    else if (r.kind === "del") del++;
    else if (r.kind === "mod") mod++;
  }
  return { add, del, mod };
}

/** Converte um result set em linhas de texto (TSV) para o diff. */
export function resultToLines(columns: string[], rows: (string | null)[][]): string[] {
  const head = columns.join("\t");
  return [head, ...rows.map((r) => r.map((v) => v ?? "").join("\t"))];
}

/* -------- Diff em GRADE (alinha linhas de dados e marca células) -------- */

export interface GridDiffRow {
  kind: RowKind;
  lnA: number | null;
  lnB: number | null;
  a: (string | null)[] | null; // células do lado A (null = filler)
  b: (string | null)[] | null;
  /** Índices de coluna que diferem (em linhas "mod"). */
  changed: number[];
}

/** Alinha as linhas de dados de A e B (LCS pela linha inteira) e, nas linhas
 *  modificadas, marca quais células mudaram. Header fica fora (é a mesma grade). */
export function alignedGrid(
  rowsA: (string | null)[][],
  rowsB: (string | null)[][],
  opts?: { ignoreWs?: boolean },
): GridDiffRow[] {
  const ignoreWs = opts?.ignoreWs ?? false;
  const norm = (v: string | null) => {
    const s = v ?? "";
    return ignoreWs ? s.replace(/\s+/g, " ").trim() : s;
  };
  const keyOf = (r: (string | null)[]) => r.map(norm).join("\u0001");
  const x = rowsA.map(keyOf);
  const y = rowsB.map(keyOf);
  const n = x.length;
  const m = y.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) ops.push({ t: "eq", ia: i++, ib: j++ });
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) ops.push({ t: "del", ia: i++ });
    else ops.push({ t: "ins", ib: j++ });
  }
  while (i < n) ops.push({ t: "del", ia: i++ });
  while (j < m) ops.push({ t: "ins", ib: j++ });

  const changedCols = (a: (string | null)[], b: (string | null)[]) => {
    const cols: number[] = [];
    const len = Math.max(a.length, b.length);
    for (let c = 0; c < len; c++) if (norm(a[c] ?? null) !== norm(b[c] ?? null)) cols.push(c);
    return cols;
  };

  const out: GridDiffRow[] = [];
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    if (op.t === "eq") {
      out.push({ kind: "eq", lnA: op.ia! + 1, lnB: op.ib! + 1, a: rowsA[op.ia!], b: rowsB[op.ib!], changed: [] });
      continue;
    }
    const dels: Op[] = [];
    const ins: Op[] = [];
    while (k < ops.length && ops[k].t === "del") dels.push(ops[k++]);
    while (k < ops.length && ops[k].t === "ins") ins.push(ops[k++]);
    k--;
    const max = Math.max(dels.length, ins.length);
    for (let r = 0; r < max; r++) {
      const d = dels[r];
      const ic = ins[r];
      if (d && ic) {
        out.push({
          kind: "mod",
          lnA: d.ia! + 1,
          lnB: ic.ib! + 1,
          a: rowsA[d.ia!],
          b: rowsB[ic.ib!],
          changed: changedCols(rowsA[d.ia!], rowsB[ic.ib!]),
        });
      } else if (d) {
        out.push({ kind: "del", lnA: d.ia! + 1, lnB: null, a: rowsA[d.ia!], b: null, changed: [] });
      } else {
        out.push({ kind: "add", lnA: null, lnB: ic.ib! + 1, a: null, b: rowsB[ic.ib!], changed: [] });
      }
    }
  }
  return out;
}

export function gridCounts(rows: GridDiffRow[]): { add: number; del: number; mod: number } {
  let add = 0;
  let del = 0;
  let mod = 0;
  for (const r of rows) {
    if (r.kind === "add") add++;
    else if (r.kind === "del") del++;
    else if (r.kind === "mod") mod++;
  }
  return { add, del, mod };
}
