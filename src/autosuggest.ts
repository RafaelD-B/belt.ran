// Autosuggest estilo shell (fish/zsh-autosuggestions): ao digitar, sugere o
// RESTO de uma consulta do histórico como texto fantasma. Puro e testável — a
// ponte com o Monaco (inline completions) vive em completion.ts.
//
// Segurança: senhas em comandos de criação de login/usuário são OFUSCADAS na
// sugestão (nunca mostradas em claro no fantasma nem reinseridas ao aceitar).

const MASK = "••••••";

// Literais de senha por engine: PASSWORD '…' / = '…' (PG, SQL Server),
// IDENTIFIED [WITH plugin] BY '…' (MySQL/Doris/ClickHouse), pwd: '…' (mongosh).
const SECRET_PATTERNS: RegExp[] = [
  /(password\s*=?\s*)(['"])[^'"]*?\2/gi,
  /(identified\s+(?:with\s+[^\s]+\s+)?by\s+)(['"])[^'"]*?\2/gi,
  /(\bpwd\s*[:=]\s*)(['"])[^'"]*?\2/gi,
];

/** Ofusca senhas em comandos de criação de login/usuário, preservando aspas. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (_m, kw, quote) => `${kw}${quote}${MASK}${quote}`);
  }
  return out;
}

/** true se o prefixo termina DENTRO de uma string (nº ímpar de aspas). */
function insideStringLiteral(prefix: string): boolean {
  const singles = (prefix.match(/'/g) ?? []).length;
  const doubles = (prefix.match(/"/g) ?? []).length;
  return singles % 2 === 1 || doubles % 2 === 1;
}

/**
 * Sugestão fantasma para `prefix` a partir do `history` (mais recente primeiro).
 * Devolve só o RESTO (o que viria depois do que já foi digitado), com senhas
 * ofuscadas; `null` quando não há o que sugerir.
 */
export function suggestCompletion(prefix: string, history: string[]): string | null {
  if (prefix.trim().length < 2) return null;
  // Não sugere no meio de uma string aberta (evita vazar/embaralhar a senha).
  if (insideStringLiteral(prefix)) return null;

  for (const sql of history) {
    if (sql.length > prefix.length && sql.startsWith(prefix)) {
      // Ofusca no texto COMPLETO e recorta pelo tamanho do prefixo ofuscado —
      // assim a senha some mesmo quando a keyword ficou no prefixo.
      const maskedFull = redactSecrets(sql);
      const maskedPrefixLen = redactSecrets(prefix).length;
      const rest = maskedFull.slice(maskedPrefixLen);
      return rest.length > 0 ? rest : null;
    }
  }
  return null;
}
