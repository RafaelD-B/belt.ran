// I/O da biblioteca em pasta atrás de uma interface: a implementação real usa
// os comandos Tauri; os testes injetam um sistema de arquivos em memória.

import { invoke } from "@tauri-apps/api/core";
import { documentDir } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

export interface FsEntry {
  name: string;
  is_dir: boolean;
}

export interface LibraryFs {
  documentDir(): Promise<string>;
  /** Conteúdo de um diretório (sem ocultos). Falha se não existir/sem permissão. */
  listDir(path: string): Promise<FsEntry[]>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  /** Cria o diretório (e os pais); não falha se já existir. */
  mkdir(path: string): Promise<void>;
  /** Renomeia/move; falha se o destino já existir. */
  rename(from: string, to: string): Promise<void>;
  /** Manda para a Lixeira do sistema. */
  trash(path: string): Promise<void>;
  /** Mostra o item no Finder/Explorer. */
  reveal(path: string): Promise<void>;
  /** `library.json` na pasta de config — lido pelo `beltran mcp` (agentes). */
  loadSettings(): Promise<string>;
  saveSettings(content: string): Promise<void>;
}

/** = `LIBRARY_STORE` em `src-tauri/src/agent/docs.rs`. */
export const LIBRARY_STORE = "library.json";

/** O que o servidor MCP precisa saber da biblioteca. */
export interface LibrarySettings {
  root: string;
  /** Agentes podem listar/ler os cadernos (opt-in). */
  agentDocs: boolean;
}

export const tauriLibraryFs: LibraryFs = {
  documentDir: () => documentDir(),
  listDir: (path) => invoke<FsEntry[]>("list_dir", { path }),
  readText: (path) => invoke<string>("read_text_file", { path }),
  writeText: (path, content) => invoke<void>("save_text_file", { path, content }),
  mkdir: (path) => invoke<void>("create_dir", { path }),
  rename: (from, to) => invoke<void>("rename_path", { from, to }),
  trash: (path) => invoke<void>("move_to_trash", { path }),
  reveal: (path) => revealItemInDir(path),
  loadSettings: () => invoke<string>("read_app_store", { name: LIBRARY_STORE }),
  saveSettings: (content) => invoke<void>("write_app_store", { name: LIBRARY_STORE, content }),
};

/** Junta a raiz absoluta com um caminho relativo da biblioteca ("a/b.md"). */
export function absPath(root: string, rel: string | null): string {
  if (!rel) return root;
  return `${root.replace(/[/\\]+$/, "")}/${rel}`;
}
