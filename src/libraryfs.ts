// Biblioteca em pasta: o formato dos arquivos e a montagem da biblioteca a
// partir deles. PURO (sem I/O) — o hook useQueryLibrary faz a leitura/escrita.
//
//   caderno  → <nome>.md  = frontmatter (id, emoji, driver, conn, tags,
//              description) + docToMarkdown dos blocos
//   consulta → <nome>.sql = `-- belt.ran: id=… driver=… conn=… tags=…` + SQL
//   pasta    → subdiretório (QueryFolder.id = caminho relativo)
//
// Conexões são gravadas pelo NOME (`conn=<nome>`), o que funciona na máquina
// de um colega; ao ler, o nome vira o profileId local de mesmo nome.

import type { ConnectionProfile, DriverKind } from "./types";
import type { DocCell, QueryFolder, QueryVersion, SavedQuery } from "./savedqueries";
import { connToken, docToMarkdown, markdownToCells, parseConnToken } from "./docfile";
import type { LibraryLocal } from "./librarylocal";
import { t } from "./i18n";

type Profiles = Pick<ConnectionProfile, "id" | "name">[];

/** Metadados de um item gravados no arquivo (o resto é pessoal/local). */
export interface ItemMeta {
  id: string;
  emoji?: string;
  driver?: DriverKind;
  /** Conexão padrão, pelo nome. */
  conn?: string;
  tags: string[];
  description?: string;
}

export interface LibraryFile {
  /** Caminho relativo à raiz, com "/" (ex.: "Relatórios/Top clientes.sql"). */
  relPath: string;
  content: string;
}

export interface ParsedFile {
  relPath: string;
  /** Pasta relativa (null = raiz). */
  dir: string | null;
  /** Nome exibido (nome do arquivo sem extensão). */
  name: string;
  kind: "doc" | "query";
  /** null quando o arquivo não tem frontmatter/cabeçalho do belt.ran. */
  meta: ItemMeta | null;
  cells: DocCell[];
  sql: string;
  conflict: boolean;
}

// ---------------------------------------------------------------- conexão --

/** Nome a gravar para a conexão de um bloco: o nome do perfil; senão o nome
 *  pendente (`connName`); senão o valor cru (id de um perfil que sumiu). */
export function connNameFor(profileId: string | undefined, connName: string | undefined, profiles: Profiles): string | undefined {
  if (profileId) return profiles.find((p) => p.id === profileId)?.name ?? profileId;
  return connName;
}

/** Resolve um `conn=` lido do arquivo: nome de perfil local → seu id; id de um
 *  perfil (arquivos exportados antes da biblioteca em pasta) → esse id; senão
 *  fica pendente como `connName`. */
export function resolveConn(value: string | undefined, profiles: Profiles): { profileId?: string; connName?: string } {
  if (!value) return {};
  const byName = profiles.find((p) => p.name === value);
  if (byName) return { profileId: byName.id };
  const byId = profiles.find((p) => p.id === value);
  if (byId) return { profileId: byId.id };
  return { connName: value };
}

// ---------------------------------------------------------- nome de arquivo --

/** Troca o que o sistema de arquivos não aceita (`/\:*?"<>|`) por `_`; mantém
 *  acentos. Nome iniciado por "." viraria arquivo oculto (ignorado na leitura). */
export function sanitizeFileBase(name: string): string {
  const s = name.replace(/[/\\:*?"<>|]/g, "_").replace(/[\r\n\t]/g, " ").trim().replace(/^\.+/, (m) => "_".repeat(m.length));
  return s || t("lib.untitled");
}

/** Nome de arquivo único na pasta: `<nome>.<ext>`, `<nome>-2.<ext>`, …
 *  `taken` = nomes já usados na pasta (comparados sem caixa). */
export function uniqueFileName(name: string, ext: "md" | "sql", taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const base = sanitizeFileBase(name);
  let candidate = `${base}.${ext}`;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base}-${n}.${ext}`;
  return candidate;
}

export function joinRel(dir: string | null, file: string): string {
  return dir ? `${dir}/${file}` : file;
}

export function dirOf(relPath: string): string | null {
  const i = relPath.lastIndexOf("/");
  return i < 0 ? null : relPath.slice(0, i);
}

export function baseOf(relPath: string): string {
  return relPath.slice(relPath.lastIndexOf("/") + 1);
}

// ---------------------------------------------------------------- conflito --

/** Marcadores de conflito do Git (`<<<<<<< `) no início de alguma linha. */
export function hasConflictMarkers(content: string): boolean {
  return /^<{7} /m.test(content);
}

// ------------------------------------------------------------- frontmatter --

/** Valor YAML: cru quando é seguro; senão entre aspas duplas (JSON é YAML válido). */
function yamlValue(v: string): string {
  const flat = v.replace(/[\r\n]+/g, " ");
  const unsafe = flat !== flat.trim() || /^[-?:,[\]{}#&*!|>'"%@`]/.test(flat) || /: | #/.test(flat) || flat === "";
  return unsafe ? JSON.stringify(flat) : flat;
}

function readYamlValue(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function tagList(tags: string[]): string {
  return `[${tags.map((t) => yamlValue(t.replace(/[,[\]]/g, " ").trim())).join(", ")}]`;
}

function readTagList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
  return inner
    .split(",")
    .map((t) => readYamlValue(t))
    .filter(Boolean);
}

function frontmatter(meta: ItemMeta): string {
  const lines = [`id: ${yamlValue(meta.id)}`];
  if (meta.emoji) lines.push(`emoji: ${yamlValue(meta.emoji)}`);
  if (meta.driver) lines.push(`driver: ${meta.driver}`);
  if (meta.conn) lines.push(`conn: ${yamlValue(meta.conn)}`);
  if (meta.tags.length) lines.push(`tags: ${tagList(meta.tags)}`);
  if (meta.description) lines.push(`description: ${yamlValue(meta.description)}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

function parseFrontmatter(content: string): { meta: ItemMeta | null; body: string } {
  const text = content.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { meta: null, body: text };
  const end = text.indexOf("\n---\n", 4);
  const endAtEof = end < 0 && text.endsWith("\n---") ? text.length - 4 : -1;
  const stop = end >= 0 ? end : endAtEof;
  if (stop < 0) return { meta: null, body: text };
  const fields: Record<string, string> = {};
  for (const line of text.slice(4, stop).split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1);
  }
  const body = end >= 0 ? text.slice(end + 5) : "";
  if (!fields.id) return { meta: null, body: text };
  return {
    meta: {
      id: readYamlValue(fields.id),
      emoji: fields.emoji !== undefined ? readYamlValue(fields.emoji) : undefined,
      driver: fields.driver !== undefined ? (readYamlValue(fields.driver) as DriverKind) : undefined,
      conn: fields.conn !== undefined ? readYamlValue(fields.conn) : undefined,
      tags: fields.tags !== undefined ? readTagList(fields.tags) : [],
      description: fields.description !== undefined ? readYamlValue(fields.description) : undefined,
    },
    body,
  };
}

// --------------------------------------------------------- cabeçalho .sql --

const SQL_HEADER = /^-- belt\.ran:(.*)$/;

/** `chave=valor` com aspas quando o valor tem espaço/aspas (mesma regra do conn=). */
function token(key: string, value: string): string {
  return connToken(value).replace(/^conn=/, `${key}=`);
}

function readToken(line: string, key: string): string | undefined {
  // Reaproveita o leitor do conn= trocando a chave procurada.
  const m = line.match(new RegExp(`\\b${key}=(?:"((?:[^"\\\\]|\\\\.)*)"|(\\S+))`));
  if (!m) return undefined;
  return m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
}

function sqlHeader(meta: ItemMeta): string {
  const parts = [token("id", meta.id)];
  if (meta.driver) parts.push(token("driver", meta.driver));
  if (meta.conn) parts.push(connToken(meta.conn));
  if (meta.tags.length) parts.push(token("tags", meta.tags.map((t) => t.replace(/,/g, " ").trim()).join(",")));
  if (meta.description) parts.push(token("description", meta.description.replace(/[\r\n]+/g, " ")));
  return `-- belt.ran: ${parts.join(" ")}\n`;
}

// ----------------------------------------------------------- serialização --

/** Blocos → FileCell com a conexão pelo NOME. */
function cellsForFile(cells: DocCell[], profiles: Profiles) {
  return cells.map((c) => ({
    kind: c.kind,
    text: c.text,
    chart: c.chart,
    profileId: connNameFor(c.profileId, c.connName, profiles),
  }));
}

export function serializeDoc(meta: ItemMeta, cells: DocCell[], profiles: Profiles): string {
  return frontmatter(meta) + "\n" + docToMarkdown(cellsForFile(cells, profiles));
}

export function serializeQuery(meta: ItemMeta, sql: string): string {
  const body = sql.replace(/\r\n/g, "\n");
  return sqlHeader(meta) + (body.endsWith("\n") ? body : body + "\n");
}

/** Lê um arquivo da pasta. `.md` → caderno, `.sql` → consulta. */
export function parseLibraryFile(relPath: string, content: string, profiles: Profiles): ParsedFile {
  const file = baseOf(relPath);
  const kind: "doc" | "query" = /\.md$/i.test(file) ? "doc" : "query";
  const name = file.replace(/\.(md|sql)$/i, "");
  const conflict = hasConflictMarkers(content);
  const base = { relPath, dir: dirOf(relPath), name, kind, conflict };
  if (kind === "doc") {
    const { meta, body } = parseFrontmatter(content);
    const cells: DocCell[] = markdownToCells(body).map((c, i) => {
      const { profileId, connName } = resolveConn(c.profileId, profiles);
      const cell: DocCell = { id: `c${i + 1}`, kind: c.kind, text: c.text };
      if (c.chart) cell.chart = c.chart;
      if (profileId) cell.profileId = profileId;
      if (connName) cell.connName = connName;
      return cell;
    });
    return { ...base, meta, cells, sql: "" };
  }
  const text = content.replace(/\r\n/g, "\n");
  const nl = text.indexOf("\n");
  const first = nl < 0 ? text : text.slice(0, nl);
  const h = first.match(SQL_HEADER);
  if (!h) return { ...base, meta: null, cells: [], sql: text.replace(/\n$/, "") };
  const line = h[1];
  const id = readToken(line, "id");
  const sql = (nl < 0 ? "" : text.slice(nl + 1)).replace(/\n$/, "");
  if (!id) return { ...base, meta: null, cells: [], sql: text.replace(/\n$/, "") };
  const tags = readToken(line, "tags");
  return {
    ...base,
    meta: {
      id,
      driver: readToken(line, "driver") as DriverKind | undefined,
      conn: parseConnToken(line),
      tags: tags ? tags.split(",").map((t) => t.trim()).filter(Boolean) : [],
      description: readToken(line, "description"),
    },
    cells: [],
    sql,
  };
}

// ------------------------------------------------------- montar a biblioteca --

/** Assinatura do conteúdo de blocos (ignora ids e saídas de execução) — para
 *  comparar "o que está no disco" com "o que está na aba". */
export function cellsSignature(cells: Pick<DocCell, "kind" | "text" | "chart" | "profileId" | "connName">[]): string {
  return JSON.stringify(
    cells.map((c) => [c.kind, c.text.trim(), c.chart ?? null, c.profileId ?? null, c.connName ?? null]),
  );
}

/** Id de um arquivo sem metadados: estável pelo caminho, até o app salvá-lo. */
export function fileId(relPath: string): string {
  return `file:${relPath}`;
}

export interface LibraryView {
  queries: SavedQuery[];
  folders: QueryFolder[];
  /** id do item → caminho relativo do arquivo. */
  paths: Map<string, string>;
}

/** Monta a biblioteca a partir dos arquivos lidos + o estado pessoal. A
 *  versão atual é sempre a do disco; o histórico local vem atrás dela. */
export function buildLibrary(
  files: LibraryFile[],
  dirs: string[],
  local: LibraryLocal,
  profiles: Profiles,
  now: number,
): LibraryView {
  const paths = new Map<string, string>();
  const queries: SavedQuery[] = [];
  for (const f of files) {
    const p = parseLibraryFile(f.relPath, f.content, profiles);
    let id = p.meta?.id ?? fileId(f.relPath);
    // Dois arquivos com o mesmo id (ex.: cópia feita no Finder): o segundo
    // vira item próprio pelo caminho, para nenhum sobrescrever o outro.
    if (paths.has(id)) id = fileId(f.relPath);
    paths.set(id, f.relPath);
    const mine = local.items[id] ?? {};
    const current: QueryVersion = p.kind === "doc" ? { sql: "", cells: p.cells, savedAt: now } : { sql: p.sql, savedAt: now };
    const history = mine.versions ?? [];
    const top = history[0];
    const same =
      top &&
      (p.kind === "doc"
        ? cellsSignature(top.cells ?? []) === cellsSignature(p.cells)
        : top.sql.trim() === p.sql.trim());
    const versions = same ? [{ ...current, savedAt: top.savedAt }, ...history.slice(1)] : [current, ...history];
    const q: SavedQuery = {
      id,
      name: p.name,
      kind: p.kind,
      emoji: p.kind === "doc" ? p.meta?.emoji ?? "📓" : p.meta?.emoji,
      driver: p.meta?.driver,
      createdAt: versions[versions.length - 1]?.savedAt ?? now,
      updatedAt: versions[0]?.savedAt ?? now,
      folderId: p.dir,
      tags: p.meta?.tags ?? [],
      description: p.meta?.description,
      starred: mine.starred ?? false,
      params: mine.params,
      versions,
    };
    if (p.meta?.conn) q.conn = p.meta.conn;
    if (p.conflict) q.conflict = true;
    queries.push(q);
  }
  queries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const folders: QueryFolder[] = [...new Set(dirs)]
    .sort((a, b) => a.localeCompare(b))
    .map((rel) => {
      const f: QueryFolder = { id: rel, name: baseOf(rel), parentId: dirOf(rel), createdAt: 0 };
      const color = local.folderColors[rel];
      if (color) f.color = color;
      return f;
    });
  return { queries, folders, paths };
}

/** Metadados de arquivo de um item da biblioteca. */
export function metaOf(q: SavedQuery): ItemMeta {
  const m: ItemMeta = { id: q.id, tags: q.tags };
  if (q.kind === "doc" && q.emoji) m.emoji = q.emoji;
  if (q.driver) m.driver = q.driver;
  if (q.conn) m.conn = q.conn;
  if (q.description) m.description = q.description;
  return m;
}

/** Conteúdo do arquivo de um item, a partir da sua versão atual. */
export function serializeItem(q: SavedQuery, profiles: Profiles): string {
  const v = q.versions[0];
  return q.kind === "doc" ? serializeDoc(metaOf(q), v?.cells ?? [], profiles) : serializeQuery(metaOf(q), v?.sql ?? "");
}

// ---------------------------------------------------------------- migração --

export interface MigrationPlan {
  dirs: string[];
  files: LibraryFile[];
  local: LibraryLocal;
}

/** Plano de migração do localStorage antigo para arquivos: a árvore de pastas
 *  vira subdiretórios (pelos nomes, seguindo `parentId`), cada item vira um
 *  arquivo com o MESMO id, e o que é pessoal vai para o estado local. */
export function planMigration(queries: SavedQuery[], folders: QueryFolder[], profiles: Profiles): MigrationPlan {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const dirPath = new Map<string, string>();
  const usedInDir = new Map<string | null, Set<string>>();
  const used = (dir: string | null) => {
    let s = usedInDir.get(dir);
    if (!s) usedInDir.set(dir, (s = new Set()));
    return s;
  };
  const resolveDir = (id: string | null, seen = new Set<string>()): string | null => {
    if (id === null) return null;
    const known = dirPath.get(id);
    if (known !== undefined) return known;
    const f = byId.get(id);
    if (!f || seen.has(id)) return null; // pasta órfã/ciclo → raiz
    seen.add(id);
    const parent = resolveDir(f.parentId, seen);
    let base = sanitizeFileBase(f.name);
    const taken = used(parent);
    for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${sanitizeFileBase(f.name)}-${n}`;
    taken.add(base.toLowerCase());
    const rel = joinRel(parent, base);
    dirPath.set(id, rel);
    return rel;
  };
  const local: LibraryLocal = { items: {}, folderColors: {} };
  for (const f of folders) {
    const rel = resolveDir(f.id);
    if (rel && f.color) local.folderColors[rel] = f.color;
  }
  const files: LibraryFile[] = [];
  for (const q of queries) {
    const dir = resolveDir(q.folderId);
    const file = uniqueFileName(q.name, q.kind === "doc" ? "md" : "sql", used(dir));
    used(dir).add(file.toLowerCase());
    files.push({ relPath: joinRel(dir, file), content: serializeItem(q, profiles) });
    const item: LibraryLocal["items"][string] = {};
    if (q.starred) item.starred = true;
    if (q.params && Object.keys(q.params).length) item.params = q.params;
    if (q.versions.length) item.versions = q.versions;
    local.items[q.id] = item;
  }
  return { dirs: [...dirPath.values()], files, local };
}
