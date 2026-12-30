// Espelho de `MaskRules::is_masked` (src-tauri/src/agent/mask.rs): quais colunas o agente recebe mascaradas.
// Serve só para PRÉ-VISUALIZAR («O que o agente enxerga»); quem mascara de fato é o Rust.

/** Nomes que denunciam dado sensível (subcadeia, sem caixa). */
export const AUTO_PARTS = [
  "email", "e_mail", "cpf", "cnpj", "ssn", "passport", "passaporte", "telefone", "phone", "celular",
  "mobile", "whatsapp", "password", "passwd", "senha", "secret", "token", "apikey", "api_key",
  "card_number", "cardnumber", "cartao", "iban", "birth", "nascimento", "salario", "salary",
];
/** Nomes curtos demais para subcadeia: só exatos. */
export const AUTO_EXACT = ["rg", "pis", "cvv", "pin"];

export interface MaskRules {
  /** Máscara automática por nome (padrão: ligada). */
  auto: boolean;
  /** Nomes exatos informados pela pessoa. */
  columns: string[];
}

export const maskRulesOf = (g: { maskAuto?: boolean; maskColumns?: string[] }): MaskRules => ({
  auto: g.maskAuto !== false,
  columns: g.maskColumns ?? [],
});

export function isMasked(rules: MaskRules, column: string): boolean {
  let c = column.trim().replace(/^["`[\]]+|["`[\]]+$/g, "").toLowerCase();
  c = c.split(".").pop() ?? c;
  if (rules.columns.some((m) => m.trim().toLowerCase() === c)) return true;
  return rules.auto && (AUTO_EXACT.includes(c) || AUTO_PARTS.some((p) => c.includes(p)));
}
