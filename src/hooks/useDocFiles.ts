import { useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { ConnectionProfile, NotebookCell, QueryTab } from "../types";
import { currentCells, type DocCell, type SavedQuery } from "../savedqueries";
import { docToMarkdown, markdownToCells } from "../docfile";
import { cellsSignature, connNameFor } from "../libraryfs";
import { cellsFromDisk, decideSave, reconcileDocTab } from "../docsync";
import type { QueryLibrary } from "./useQueryLibrary";
import { t } from "../i18n";

/** Subconjunto da biblioteca que os cadernos usam (facilita testar). */
type DocLibrary = Pick<QueryLibrary, "queries" | "loaded" | "saveDoc" | "updateDocCells" | "updateDocParams" | "readDiskCells">;

interface Params {
  tabs: QueryTab[];
  activeTabId: string | null;
  profiles: ConnectionProfile[];
  library: DocLibrary;
  patchTab: (id: string, patch: Partial<QueryTab>) => void;
  newTab: (profile: ConnectionProfile, initialSql?: string, kind?: QueryTab["kind"]) => Promise<string>;
  askText: (title: string, initial: string, onConfirm: (v: string) => void, opts?: { placeholder?: string; confirmLabel?: string }) => void;
  askChoice: (title: string, message: string, labels: { primary: string; secondary: string }) => Promise<"primary" | "secondary" | null>;
  /** Nota de status passageira (barra inferior). */
  note: (text: string, ms?: number) => void;
}

/** Células da aba → blocos do arquivo (sem saída de execução). */
function docCells(cells: NotebookCell[] | undefined): DocCell[] {
  return (cells ?? []).map((c) => {
    const d: DocCell = { id: c.id, kind: c.kind, text: c.text };
    if (c.chart) d.chart = c.chart;
    if (c.profileId) d.profileId = c.profileId;
    if (c.connName) d.connName = c.connName;
    return d;
  });
}

/**
 * Cadernos ↔ biblioteca em pasta: abrir, salvar (com a checagem de mudança
 * feita por fora), importar/exportar `.md`, e manter as abas abertas em dia
 * quando a pasta é relida (git pull, arquivo apagado, conflito).
 */
export function useDocFiles({ tabs, activeTabId, profiles, library, patchTab, newTab, askText, askChoice, note }: Params) {
  // Releu a pasta → reconcilia cada aba de caderno vinculada a um arquivo.
  useEffect(() => {
    if (!library.loaded) return;
    for (const tab of tabs) {
      if (tab.kind !== "notebook" || !tab.docId) continue;
      const patch = reconcileDocTab(tab, library.queries.find((q) => q.id === tab.docId));
      if (patch) patchTab(tab.id, patch);
    }
    // só quando a biblioteca muda; abas novas já nascem com docBase
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.queries, library.loaded]);

  // Salva o caderno ativo na biblioteca (cria o arquivo ou grava nova versão).
  const saveActiveDoc = useCallback(async () => {
    const tab = tabs.find((x) => x.id === activeTabId);
    if (!tab || tab.kind !== "notebook") return;
    const cells = docCells(tab.cells);
    const params = tab.docParams ?? {};
    const profile = profiles.find((p) => p.id === tab.profileId);
    if (tab.docId) {
      const decision = decideSave(tab, await library.readDiskCells(tab.docId));
      if (decision === "conflict") {
        note(t("lib.conflictNoSave"), 5000);
        return;
      }
      if (decision === "diverged") {
        const choice = await askChoice(t("lib.divergedTitle"), t("lib.divergedMsg"), {
          primary: t("lib.keepMine"),
          secondary: t("lib.loadDisk"),
        });
        if (choice === null) return;
        if (choice === "secondary") {
          const disk = (await library.readDiskCells(tab.docId)) ?? [];
          patchTab(tab.id, { cells: cellsFromDisk(disk), docBase: cellsSignature(disk) });
          return;
        }
      }
      const ok =
        decision === "recreate"
          ? await library.saveDoc(tab.docId, tab.docName ?? t("lib.untitled"), cells, profile?.driver, null, tab.docEmoji ?? "📓")
          : await library.updateDocCells(tab.docId, cells);
      if (!ok) return;
      library.updateDocParams(tab.docId, params);
      patchTab(tab.id, { docBase: cellsSignature(cells), docRemoved: false });
      note(t("note.newVersionSaved"), 3000);
      return;
    }
    askText(
      t("library.saveNotebookTitle"),
      "",
      (name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const id = crypto.randomUUID();
        void library.saveDoc(id, trimmed, cells, profile?.driver).then((ok) => {
          if (!ok) return;
          library.updateDocParams(id, params);
          patchTab(tab.id, { docId: id, docName: trimmed, docEmoji: "📓", title: trimmed, docBase: cellsSignature(cells) });
          note(t("note.notebookSaved"), 3000);
        });
      },
      { placeholder: t("library.notebookPlaceholder"), confirmLabel: t("common.save") },
    );
  }, [tabs, activeTabId, profiles, library, patchTab, askText, askChoice, note]);

  // Exporta uma CÓPIA do caderno ativo como .md (fora da biblioteca).
  const exportActiveDoc = useCallback(async () => {
    const tab = tabs.find((x) => x.id === activeTabId);
    if (!tab || tab.kind !== "notebook") return;
    const cells = docCells(tab.cells).map((c) => ({ ...c, profileId: connNameFor(c.profileId, c.connName, profiles) }));
    const base = (tab.docName ?? t("tab.notebook").toLowerCase()).replace(/[^\w.-]+/g, "_");
    const path = await save({ defaultPath: `${base}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (!path) return;
    try {
      await invoke("save_text_file", { path, content: docToMarkdown(cells) });
      note(t("note.saved", { path }), 4000);
    } catch (e) {
      note(t("note.exportFailed", { error: String(e) }), 4000);
    }
  }, [tabs, activeTabId, profiles, note]);

  // Abre um caderno da biblioteca numa aba vinculada ao arquivo. A conexão
  // padrão gravada no arquivo (pelo nome) vence, quando existe aqui.
  const openDoc = useCallback(
    (profile: ConnectionProfile, q: SavedQuery) => {
      void (async () => {
        const target = (q.conn && profiles.find((p) => p.name === q.conn)) || profile;
        const tabId = await newTab(target, "", "notebook");
        const cells = cellsFromDisk(currentCells(q));
        patchTab(tabId, {
          cells: cells.length ? cells : undefined,
          docId: q.id,
          docName: q.name,
          docEmoji: q.emoji ?? "📓",
          title: q.name,
          docParams: q.params,
          docBase: cellsSignature(currentCells(q)),
          docConflict: q.conflict ? true : undefined,
        });
      })();
    },
    [profiles, newTab, patchTab],
  );

  // Importa um .md de fora → vira um caderno na biblioteca e abre.
  const importDoc = useCallback(
    async (fallback: ConnectionProfile | undefined) => {
      const path = await open({ filters: [{ name: "Markdown", extensions: ["md"] }] });
      if (!path || typeof path !== "string" || !fallback) return;
      try {
        const md = await invoke<string>("read_text_file", { path });
        const cells: DocCell[] = markdownToCells(md).map((c) => {
          const byName = c.profileId ? profiles.find((p) => p.name === c.profileId || p.id === c.profileId) : undefined;
          const d: DocCell = { id: crypto.randomUUID(), kind: c.kind, text: c.text };
          if (c.chart) d.chart = c.chart;
          if (byName) d.profileId = byName.id;
          else if (c.profileId) d.connName = c.profileId;
          return d;
        });
        const name = path.split(/[/\\]/).pop()?.replace(/\.md$/, "") ?? t("nb.imported");
        const id = crypto.randomUUID();
        if (!(await library.saveDoc(id, name, cells, fallback.driver))) return;
        const now = Date.now();
        openDoc(fallback, {
          id, name, kind: "doc", emoji: "📓", createdAt: now, updatedAt: now,
          folderId: null, tags: [], starred: false, versions: [{ sql: "", cells, savedAt: now }],
        });
      } catch (e) {
        note(t("note.importFailed", { error: String(e) }), 4000);
      }
    },
    [profiles, library, openDoc, note],
  );

  return { saveActiveDoc, exportActiveDoc, openDoc, importDoc };
}
