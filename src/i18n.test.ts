import { afterEach, describe, expect, it } from "vitest";
import { fmtDate, fmtNumber, setLang, t, tn } from "./i18n";
import { en } from "./locales/en";
import type { MessageKey } from "./locales/en";
import { pt } from "./locales/pt";
import { es } from "./locales/es";

afterEach(() => setLang("en"));

describe("t / tn / fmt", () => {
  it("traduz pelo idioma atual e troca ao vivo", () => {
    setLang("en");
    expect(t("settings.theme")).toBe("Theme");
    setLang("pt");
    expect(t("settings.theme")).toBe("Tema");
  });

  it("plural pelo idioma, com a contagem formatada", () => {
    setLang("en");
    expect(tn("grid.rows", 1)).toBe("1 row");
    expect(tn("grid.rows", 1234)).toBe("1,234 rows");
    setLang("pt");
    expect(tn("grid.rows", 1)).toBe("1 linha");
    expect(tn("grid.rows", 0)).toBe("0 linhas");
    expect(tn("grid.rows", 1234)).toBe("1.234 linhas");
  });

  it("número e data seguem o idioma da UI", () => {
    setLang("en");
    expect(fmtNumber(1234.5)).toBe("1,234.5");
    expect(fmtDate(Date.UTC(2026, 8, 24), { timeZone: "UTC", dateStyle: "short" })).toBe("9/24/26");
    setLang("pt");
    expect(fmtNumber(1234.5)).toBe("1.234,5");
    expect(fmtDate(Date.UTC(2026, 8, 24), { timeZone: "UTC", dateStyle: "short" })).toBe("24/09/2026");
  });
});

describe("catálogos", () => {
  const keys = Object.keys(en) as MessageKey[];
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it("es tem todo valor preenchido", () => {
    expect(keys.filter((k) => !es[k]?.trim())).toEqual([]);
  });

  it("es usa os mesmos {parâmetros} que en", () => {
    const diff = keys.filter((k) => placeholders(en[k]).join() !== placeholders(es[k]).join());
    expect(diff).toEqual([]);
  });

  it("aliases do monitor em es são identificadores SQL simples", () => {
    const bad = keys.filter((k) => k.startsWith("monitor.col.") && !/^[a-z_][a-z0-9_]*$/.test(es[k]));
    expect(bad).toEqual([]);
  });

  it("pt tem todo valor preenchido", () => {
    expect(keys.filter((k) => !pt[k]?.trim())).toEqual([]);
  });

  it("pt usa os mesmos {parâmetros} que en", () => {
    const diff = keys.filter((k) => placeholders(en[k]).join() !== placeholders(pt[k]).join());
    expect(diff).toEqual([]);
  });

  it("plural vem sempre em pares .one/.other", () => {
    const orphans = keys.filter((k) => {
      const m = /^(.*)\.(one|other)$/.exec(k);
      if (!m) return false;
      const twin = `${m[1]}.${m[2] === "one" ? "other" : "one"}`;
      return !(twin in en);
    });
    expect(orphans).toEqual([]);
  });
});

/* ------------------------- Regressão: texto pt fixo ------------------------ */

// Fontes da UI (texto cru). Catálogos e testes ficam de fora.
const SOURCES = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx", "!./locales/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const PT_CHARS = /[ãõçáéíóúâêôàÃÕÇÁÉÍÓÚÂÊÔÀ]/;

/** Linhas com acento que podem ficar fora do catálogo (ver comentário no uso). */
const ALLOWED: RegExp[] = [/\bkeywords:\s*["'`]/, /\{ id: "pt", label: "Português" \}/];

/** Remove comentários (heurística de linha: `//`, `/* … *\/`, JSDoc e `{/* … *\/}`). */
function codeLines(src: string): string[] {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of src.split("\n")) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      line = line.slice(end + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*.*?\*\//g, "");
    const open = line.indexOf("/*");
    if (open >= 0) {
      line = line.slice(0, open);
      inBlock = true;
    }
    // `//` de comentário: início da linha ou precedido de espaço (URLs têm `:` antes).
    line = line.replace(/(^|\s)\/\/.*$/, "$1");
    if (line.trim()) out.push(line);
  }
  return out;
}

function ptLiteralLines(): Record<string, number> {
  const perFile: Record<string, number> = {};
  for (const [path, src] of Object.entries(SOURCES)) {
    // Exceções de propósito: `keywords:` da paleta (sinônimos de busca bilíngues)
    // e o nome do idioma no seletor ("Português" se escreve na própria língua).
    const n = codeLines(src).filter((l) => PT_CHARS.test(l) && !ALLOWED.some((re) => re.test(l))).length;
    if (n > 0) perFile[path] = n;
  }
  return perFile;
}

/**
 * Linhas de código com texto em português fixo fora de src/locales/. Chegou a 0
 * (extração concluída) e fica travado: texto novo de UI vai para o
 * catálogo — use t("…"). Exceções legítimas entram em ALLOWED, com o motivo.
 */
const PT_LITERAL_CEILING = 0;

/**
 * Português SEM acento escapa do PT_CHARS ("Fechar", "Mensagens", "Sobre o
 * belt.ran" passaram assim até a conferência visual). Aqui: palavras comuns de
 * UI em pt dentro de TEXTO (literais de string e texto de JSX, fora de
 * comentários). Nome de variável/propriedade não conta.
 */
const PT_WORDS =
  /\b(Fechar|Salvar|Mensagens?|Adicionar|Remover|Editar|Copiar|Colar|Buscar|Usar|Duplicar|Executar|Escrever|Inserir|Trazer|Campo|Linhas?|Colunas?|Tabelas?|Consultas?|Resultados?|Sobre|Expandir|Recolher|Voltar|Limpar|Mostrar|Ocultar|Enviar|Aplicar|Selecione|Escolher|Escolha|Conectar|Desconectar|Atualizar|Gerar|Importar|Exportar|Comparar|Cancelar|Confirmar|Renomear|Excluir|Apagar|Parar|Rodar|Nenhum|Nenhuma|Novo|Nova|Sim|carregando|coletando|aguardando|banco|valor|nome|dados|pasta|abas?|caderno|biblioteca|erro|falha|salvo|salva|vazio|vazia|agora|ontem|todas?|todos|campo|operador|Favoritar|Desfavoritar|Ir para|sem cor|coluna|tabela|consulta|linha|senha|usu[aá]rio|conex[aã]o)\b/;

/** Textos (literais de string e texto de JSX) de uma linha de código. */
function textsOf(line: string): string[] {
  const lits = [...line.matchAll(/"((?:[^"\\]|\\.)*)"|`([^`]*)`|'((?:[^'\\]|\\.)*)'/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );
  const jsx = [...line.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]);
  const t = line.trim();
  // texto de JSX sozinho na linha ("Sobre o belt.ran") ou colado a uma
  // expressão ("Mensagens{err ? …}", "Resultado {i + 1}")
  const bare = /^[^{}<>=;()`"',]*[A-Za-zÀ-ú]{3,}[^{}<>=;()`"',]*$/.test(t) && t.includes(" ") ? [t] : [];
  const lead = /^([A-ZÀ-Ú][A-Za-zÀ-ú ]*[A-Za-zÀ-ú])\s*\{/.exec(t);
  const single = /^[A-ZÀ-Ú][a-zà-ú]{3,}$/.test(t) ? [t] : [];
  return [...lits, ...jsx, ...bare, ...(lead ? [lead[1]] : []), ...single];
}

/** Linhas com palavra pt que podem ficar (motivo ao lado). */
const PT_WORDS_ALLOWED: RegExp[] = [
  /\bkeywords:\s*["'`]/, // sinônimos de busca bilíngues da paleta
  /"passwd",\s*"senha"/, // nomes de coluna sensível (dados, não UI) — espelho de agent/mask.rs
];

function ptWordLines(): string[] {
  const hits: string[] = [];
  for (const [path, src] of Object.entries(SOURCES)) {
    codeLines(src).forEach((l) => {
      if (PT_WORDS_ALLOWED.some((re) => re.test(l))) return;
      const txt = textsOf(l).find((x) => PT_WORDS.test(x));
      if (txt) hits.push(`${path}: ${txt.slice(0, 80)}`);
    });
  }
  return hits;
}

describe("regressão i18n", () => {
  it("o detector ignora comentários", () => {
    const src = [
      "// ação comentada",
      "/* bloco com ação */ const a = 1;",
      "/**",
      " * JSDoc com ação",
      " */",
      "const url = 'https://x.io'; // comentário com ação",
      "const s = \"ação\";",
    ].join("\n");
    expect(codeLines(src).filter((l) => PT_CHARS.test(l))).toEqual(['const s = "ação";']);
  });

  it("o detector de palavras pt acha texto sem acento, só em texto", () => {
    expect(textsOf('<button onClick={x}>Fechar</button>').some((x) => PT_WORDS.test(x))).toBe(true);
    expect(textsOf('title="Mensagens"').some((x) => PT_WORDS.test(x))).toBe(true);
    expect(textsOf("const nome = row.valor;").some((x) => PT_WORDS.test(x))).toBe(false);
    // formas reais que escaparam do PT_CHARS antes da conferência visual:
    const pega = (l: string) => textsOf(l).some((x) => PT_WORDS.test(x));
    expect(pega('                        Mensagens{activeTab.error ? " ●" : ""}')).toBe(true);
    expect(pega("                  Sobre o belt.ran")).toBe(true);
    expect(pega("              Resultado {i + 1}")).toBe(true);
    expect(pega("            Adicionar")).toBe(true);
    expect(pega('    { label: "Duplicar", onClick: () => duplicateTab(tab.id) },')).toBe(true);
    expect(pega("                          ⤶ Inserir no editor")).toBe(true);
  });

  it("nenhuma palavra pt comum (sem acento) em texto de UI fora do catálogo", () => {
    expect(ptWordLines()).toEqual([]);
  });

  it("texto pt fixo não cresce (teto baixa a cada fatia)", () => {
    const perFile = ptLiteralLines();
    const total = Object.values(perFile).reduce((a, b) => a + b, 0);
    const top = Object.entries(perFile)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60)
      .map(([f, n]) => `${n}\t${f}`)
      .join("\n");
    expect(total, `literais pt fora do catálogo (maiores):\n${top}`).toBeLessThanOrEqual(PT_LITERAL_CEILING);
  });
});
