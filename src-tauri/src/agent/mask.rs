//! Mascaramento de dados sensíveis para AGENTES (o app continua mostrando tudo).
//!
//! Duas camadas, porque mascarar só pelo nome da coluna no resultado é fácil de
//! contornar (`select email as e`, `upper(email)`, `where email like 'a%'`):
//!
//! 1. Resultado: coluna cujo nome é sensível volta mascarada (`a***@***.com`),
//!    inclusive campos aninhados em documentos JSON (Mongo).
//!    Com a máscara automática ligada, o VALOR também conta (`mask_values`): e-mail, CPF/CNPJ
//!    (com dígito verificador), cartão (Luhn), SSN, JWT e chaves de API são mascarados mesmo numa
//!    coluna de nome inocente (`obs`, `descricao`) ou dentro de texto livre.
//! 2. Consulta: uma coluna sensível só pode aparecer como coluna SIMPLES do
//!    SELECT — com alias, função, cast, filtro, junção ou ordenação, a consulta
//!    é recusada (era o caminho para renomear ou adivinhar o valor). No Mongo,
//!    citar um campo sensível no comando é recusado.

use serde_json::Value;

use crate::engine::types::{DriverKind, QueryOutcome};

/// Nomes que denunciam dado sensível (subcadeia, sem caixa).
const AUTO_PARTS: &[&str] = &[
    "email", "e_mail", "cpf", "cnpj", "ssn", "passport", "passaporte", "telefone", "phone", "celular",
    "mobile", "whatsapp", "password", "passwd", "senha", "secret", "token", "apikey", "api_key",
    "card_number", "cardnumber", "cartao", "iban", "birth", "nascimento", "salario", "salary",
];
/// Nomes curtos demais para subcadeia: só exatos.
const AUTO_EXACT: &[&str] = &["rg", "pis", "cvv", "pin"];

#[derive(Debug, Clone, Default, PartialEq)]
pub struct MaskRules {
    pub auto: bool,
    /// Nomes exatos (sem caixa) informados pela pessoa.
    pub columns: Vec<String>,
}

impl MaskRules {
    pub fn is_active(&self) -> bool {
        self.auto || !self.columns.is_empty()
    }

    pub fn is_masked(&self, column: &str) -> bool {
        let c = column.trim().trim_matches(['"', '`', '[', ']']).to_lowercase();
        let c = c.rsplit('.').next().unwrap_or(&c).to_string();
        if self.columns.iter().any(|m| m.trim().to_lowercase() == c) {
            return true;
        }
        self.auto && (AUTO_EXACT.contains(&c.as_str()) || AUTO_PARTS.iter().any(|p| c.contains(p)))
    }
}

/// Valor mascarado: e-mail mantém a 1ª letra e o TLD; o resto, só a 1ª letra.
pub fn mask_value(v: &Value) -> Value {
    match v {
        Value::Null => Value::Null,
        Value::String(s) => Value::String(mask_text(s)),
        Value::Object(_) | Value::Array(_) => Value::String("***".into()),
        _ => Value::String("***".into()),
    }
}

fn mask_text(s: &str) -> String {
    let first: String = s.chars().take(1).collect();
    if let Some((_, domain)) = s.split_once('@') {
        let tld = domain.rsplit_once('.').map(|(_, t)| t).unwrap_or("");
        return if tld.is_empty() { format!("{first}***@***") } else { format!("{first}***@***.{tld}") };
    }
    if s.chars().count() <= 2 {
        "***".into()
    } else {
        format!("{first}***")
    }
}

/* ---------------------- Máscara por VALOR ---------------------- */

fn re(pattern: &'static str, cell: &'static std::sync::OnceLock<regex::Regex>) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).unwrap())
}

fn digits_of(s: &str) -> Vec<u32> {
    s.chars().filter_map(|c| c.to_digit(10)).collect()
}

/// Dígito verificador do CPF (11 dígitos, não todos iguais).
fn cpf_ok(d: &[u32]) -> bool {
    if d.len() != 11 || d.iter().all(|x| *x == d[0]) {
        return false;
    }
    let dv = |n: usize| {
        let sum: u32 = d[..n].iter().enumerate().map(|(i, x)| x * (n as u32 + 1 - i as u32)).sum();
        let r = (sum * 10) % 11;
        if r == 10 { 0 } else { r }
    };
    dv(9) == d[9] && dv(10) == d[10]
}

/// Dígito verificador do CNPJ (14 dígitos, não todos iguais).
fn cnpj_ok(d: &[u32]) -> bool {
    if d.len() != 14 || d.iter().all(|x| *x == d[0]) {
        return false;
    }
    let dv = |n: usize| {
        const W: [u32; 13] = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
        let w = &W[13 - n..];
        let sum: u32 = d[..n].iter().zip(w).map(|(x, w)| x * w).sum();
        let r = sum % 11;
        if r < 2 { 0 } else { 11 - r }
    };
    dv(12) == d[12] && dv(13) == d[13]
}

/// Algoritmo de Luhn (cartões), 13 a 19 dígitos.
fn luhn_ok(d: &[u32]) -> bool {
    if !(13..=19).contains(&d.len()) || d.iter().all(|x| *x == d[0]) {
        return false;
    }
    let sum: u32 = d
        .iter()
        .rev()
        .enumerate()
        .map(|(i, x)| if i % 2 == 1 { let y = x * 2; if y > 9 { y - 9 } else { y } } else { *x })
        .sum();
    sum % 10 == 0
}

/// Troca por `***` o que PARECE dado sensível no texto; `None` se nada casou. Só vale com a máscara
/// automática ligada. Há falso positivo possível (um id de 11 dígitos pode ter dígito de CPF válido
/// por acaso, ~1%): nesse caso o agente vê `***` e pede ao usuário para liberar a coluna.
pub fn mask_values(text: &str) -> Option<String> {
    use std::sync::OnceLock;
    static EMAIL: OnceLock<regex::Regex> = OnceLock::new();
    static FMT: OnceLock<regex::Regex> = OnceLock::new();
    static RUN: OnceLock<regex::Regex> = OnceLock::new();
    static CARD: OnceLock<regex::Regex> = OnceLock::new();
    static TOKEN: OnceLock<regex::Regex> = OnceLock::new();
    let mut out = text.to_string();
    let mut changed = false;
    let mut apply = |re: &regex::Regex, keep: &dyn Fn(&str) -> Option<String>| {
        let next = re.replace_all(&out, |c: &regex::Captures| keep(&c[0]).unwrap_or_else(|| c[0].to_string())).into_owned();
        if next != out {
            changed = true;
            out = next;
        }
    };
    // e-mail: mantém a 1ª letra e o TLD, como na máscara por nome
    apply(re(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", &EMAIL), &|m| Some(mask_text(m)));
    // JWT, chaves de nuvem/API, SSN e CPF/CNPJ já formatados
    apply(
        re(
            r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\b\d{3}-\d{2}-\d{4}\b",
            &TOKEN,
        ),
        &|_| Some("***".into()),
    );
    apply(re(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}\b", &FMT), &|m| {
        let d = digits_of(m);
        (cpf_ok(&d) || cnpj_ok(&d)).then(|| "***".into())
    });
    // 11/14 dígitos corridos com dígito verificador válido (CPF/CNPJ sem pontuação)
    apply(re(r"\b\d{11}\b|\b\d{14}\b", &RUN), &|m| {
        let d = digits_of(m);
        (cpf_ok(&d) || cnpj_ok(&d) || luhn_ok(&d)).then(|| "***".into())
    });
    // cartão com espaços/hífens, validado por Luhn
    apply(re(r"\b\d(?:[ -]?\d){12,18}\b", &CARD), &|m| luhn_ok(&digits_of(m)).then(|| "***".into()));
    changed.then_some(out)
}

/// Mascara chaves sensíveis em JSON aninhado (documento do Mongo como texto).
fn mask_json_tree(v: &mut Value, rules: &MaskRules) {
    match v {
        Value::Object(map) => {
            for (k, child) in map.iter_mut() {
                if rules.is_masked(k) {
                    *child = mask_value(child);
                } else {
                    mask_json_tree(child, rules);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|i| mask_json_tree(i, rules)),
        Value::String(s) if rules.auto => {
            if let Some(m) = mask_values(s) {
                *s = m;
            }
        }
        _ => {}
    }
}

/// Camada 1: aplica ao resultado. Mensagens do servidor (NOTICE etc.) saem —
/// poderiam carregar o valor por fora das colunas.
pub fn mask_outcome(o: &mut QueryOutcome, rules: &MaskRules) {
    if !rules.is_active() {
        return;
    }
    for rs in &mut o.result_sets {
        let masked: Vec<bool> = rs.columns.iter().map(|c| rules.is_masked(&c.name)).collect();
        for row in &mut rs.rows {
            for (i, cell) in row.iter_mut().enumerate() {
                if masked.get(i).copied().unwrap_or(false) {
                    *cell = mask_value(cell);
                } else if let Value::String(s) = cell {
                    // documento/JSON serializado numa célula: mascara por dentro
                    let t = s.trim_start();
                    let mut done = false;
                    if t.starts_with('{') || t.starts_with('[') {
                        if let Ok(mut tree) = serde_json::from_str::<Value>(s) {
                            mask_json_tree(&mut tree, rules);
                            *s = tree.to_string();
                            done = true;
                        }
                    }
                    // Coluna de nome inocente com valor sensível (e-mail em «obs», CPF solto, cartão…).
                    if !done && rules.auto {
                        if let Some(m) = mask_values(s) {
                            *s = m;
                        }
                    }
                }
            }
        }
    }
    if !o.messages.is_empty() {
        let n = o.messages.len();
        o.messages = vec![format!("{n} server message(s) hidden: this connection masks sensitive data for agents")];
    }
}

/// Literais e comentários fora: texto dentro de string não é coluna.
fn code_only(sql: &str) -> String {
    let c: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < c.len() {
        match c[i] {
            '\'' => {
                i += 1;
                while i < c.len() {
                    if c[i] == '\'' {
                        if c.get(i + 1) == Some(&'\'') {
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                out.push_str("''");
                i += 1;
            }
            '-' if c.get(i + 1) == Some(&'-') => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
                out.push(' ');
            }
            '/' if c.get(i + 1) == Some(&'*') => {
                i += 2;
                while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == '/') {
                    i += 1;
                }
                i += 2;
                out.push(' ');
            }
            ch => {
                out.push(ch);
                i += 1;
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Word(String),
    Sym(char),
}

fn tokens(code: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut Vec<Tok>| {
        if !cur.is_empty() {
            out.push(Tok::Word(std::mem::take(cur)));
        }
    };
    let mut quoted: Option<char> = None;
    for ch in code.chars() {
        if let Some(q) = quoted {
            if ch == q {
                quoted = None;
                flush(&mut cur, &mut out);
            } else {
                cur.push(ch);
            }
            continue;
        }
        match ch {
            '"' | '`' => {
                flush(&mut cur, &mut out);
                quoted = Some(ch);
            }
            '[' => {
                flush(&mut cur, &mut out);
                quoted = Some(']');
            }
            c if c.is_alphanumeric() || c == '_' || c == '$' => cur.push(c),
            c if c.is_whitespace() => flush(&mut cur, &mut out),
            c => {
                flush(&mut cur, &mut out);
                out.push(Tok::Sym(c));
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

fn is_kw(t: &Tok, kw: &str) -> bool {
    matches!(t, Tok::Word(w) if w.eq_ignore_ascii_case(kw))
}

/// Camada 2 (SQL): cada menção a coluna sensível tem de ser um item SIMPLES da
/// lista do SELECT — `[tabela.]coluna` entre `SELECT`/`DISTINCT`/`,` e `,`/`FROM`.
/// Devolve a coluna culpada quando não é.
pub fn sql_violation(sql: &str, rules: &MaskRules) -> Option<String> {
    if !rules.is_active() {
        return None;
    }
    let toks = tokens(&code_only(sql));
    for (i, t) in toks.iter().enumerate() {
        let Tok::Word(w) = t else { continue };
        if !rules.is_masked(w) {
            continue;
        }
        // Palavra seguida de `(` é função (ex.: uma coluna chamada token()…): não é a coluna.
        if matches!(toks.get(i + 1), Some(Tok::Sym('('))) {
            continue;
        }
        // Volta o qualificador `a.b.coluna`.
        let mut start = i;
        while start >= 2 && toks[start - 1] == Tok::Sym('.') && matches!(toks[start - 2], Tok::Word(_)) {
            start -= 2;
        }
        let before_ok = start == 0
            || matches!(toks.get(start - 1), Some(Tok::Sym(',')))
            || toks.get(start - 1).is_some_and(|p| is_kw(p, "select") || is_kw(p, "distinct") || is_kw(p, "all"));
        let after_ok = match toks.get(i + 1) {
            None => true,
            Some(Tok::Sym(',')) | Some(Tok::Sym(';')) => true,
            Some(n) => is_kw(n, "from"),
        };
        // Também tem de estar numa lista de SELECT de verdade (não num INSERT (...)).
        let in_select = toks[..start]
            .iter()
            .rev()
            .find(|t| is_kw(t, "select") || is_kw(t, "from") || is_kw(t, "where") || matches!(t, Tok::Sym('(')) || matches!(t, Tok::Sym(')')))
            .is_some_and(|t| is_kw(t, "select"));
        if !(before_ok && after_ok && in_select) {
            return Some(w.clone());
        }
    }
    None
}

/// Camada 2 (Mongo e engines de comando): o campo sensível não pode ser citado
/// no comando (filtro, projeção renomeando, pipeline) — só lido via `find`.
pub fn command_violation(text: &str, rules: &MaskRules) -> Option<String> {
    if !rules.is_active() {
        return None;
    }
    tokens(text).into_iter().find_map(|t| match t {
        Tok::Word(w) if rules.is_masked(&w) => Some(w),
        _ => None,
    })
}

/// Escrita livre: recusa o que copia ou revela um valor mascarado — coluna
/// mascarada no lado direito de um SET, no WHERE (contar as linhas afetadas
/// revelaria o valor aos poucos) ou num INSERT … SELECT. DDL, o alvo de um
/// `SET coluna =` e a lista de colunas de um INSERT são permitidos.
pub fn write_violation(sql: &str, rules: &MaskRules) -> Option<String> {
    if !rules.is_active() {
        return None;
    }
    let toks = tokens(&code_only(sql));
    let first = toks.iter().find_map(|t| match t {
        Tok::Word(w) => Some(w.to_lowercase()),
        _ => None,
    })?;
    if matches!(first.as_str(), "create" | "alter" | "drop" | "comment" | "truncate" | "rename" | "grant" | "revoke") {
        return None;
    }
    let mut depth = 0i32;
    let mut insert_cols = first == "insert";
    let mut in_insert_list = false;
    for (i, t) in toks.iter().enumerate() {
        match t {
            Tok::Sym('(') => {
                depth += 1;
                if insert_cols && depth == 1 {
                    in_insert_list = true;
                }
            }
            Tok::Sym(')') => {
                depth -= 1;
                if in_insert_list && depth == 0 {
                    in_insert_list = false;
                    insert_cols = false;
                }
            }
            Tok::Word(w) if is_kw(t, "values") || is_kw(t, "select") => {
                let _ = w;
                insert_cols = false;
            }
            Tok::Word(w) if rules.is_masked(w) && !matches!(toks.get(i + 1), Some(Tok::Sym('('))) => {
                if in_insert_list {
                    continue;
                }
                // alvo de SET: `[t.]coluna =` logo depois de SET ou de `,`
                let lhs = matches!(toks.get(i + 1), Some(Tok::Sym('=')))
                    && toks.get(i.saturating_sub(1)).is_some_and(|p| is_kw(p, "set") || *p == Tok::Sym(',') || *p == Tok::Sym('.'));
                if !lhs {
                    return Some(w.clone());
                }
            }
            _ => {}
        }
    }
    None
}

/// Escolhe a camada 2 pelo engine.
pub fn query_violation(driver: DriverKind, text: &str, rules: &MaskRules) -> Option<String> {
    match driver {
        DriverKind::Mongodb => command_violation(text, rules),
        DriverKind::Redis | DriverKind::Kafka | DriverKind::Mcp => None,
        _ => sql_violation(text, rules),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::types::{ColumnInfo, ResultSet};
    use serde_json::json;

    fn auto() -> MaskRules {
        MaskRules { auto: true, columns: vec!["observacao".into()] }
    }

    #[test]
    fn detecta_nomes_sensiveis() {
        let r = auto();
        for c in ["email", "customer_email", "CPF", "telefone_celular", "senha_hash", "api_key", "rg", "c.email", "\"Email\"", "observacao"] {
            assert!(r.is_masked(c), "{c}");
        }
        for c in ["id", "nome", "org", "status", "created_at", "total"] {
            assert!(!r.is_masked(c), "{c}");
        }
        assert!(!MaskRules::default().is_masked("email"), "desligado não mascara");
    }

    #[test]
    fn mascara_resultado_aninhado_e_mensagens() {
        let mut o = QueryOutcome {
            result_sets: vec![ResultSet {
                columns: vec![
                    ColumnInfo { name: "id".into(), type_name: "int".into() },
                    ColumnInfo { name: "email".into(), type_name: "text".into() },
                    ColumnInfo { name: "doc".into(), type_name: "json".into() },
                    ColumnInfo { name: "cpf".into(), type_name: "text".into() },
                ],
                rows: vec![vec![
                    json!("1"),
                    json!("joao.silva@empresa.com.br"),
                    json!(r#"{"nome":"Ana","contato":{"telefone":"11999998888","email":"ana@x.io"}}"#),
                    Value::Null,
                ]],
                truncated: false,
                affected_rows: None,
            }],
            elapsed_ms: 1,
            messages: vec!["NOTICE: joao.silva@empresa.com.br".into()],
            reconnected: false,
        };
        mask_outcome(&mut o, &auto());
        let row = &o.result_sets[0].rows[0];
        assert_eq!(row[0], json!("1"));
        assert_eq!(row[1], json!("j***@***.br"));
        let doc: Value = serde_json::from_str(row[2].as_str().unwrap()).unwrap();
        assert_eq!(doc["nome"], "Ana");
        assert_eq!(doc["contato"]["telefone"], "1***");
        assert_eq!(doc["contato"]["email"], "a***@***.io");
        assert_eq!(row[3], Value::Null);
        assert!(!o.messages[0].contains("joao"), "{:?}", o.messages);
    }

    #[test]
    fn coluna_simples_no_select_passa() {
        let r = auto();
        for q in [
            "select id, email from clientes",
            "select c.email, c.id from clientes c where c.id = 5",
            "SELECT DISTINCT email FROM clientes",
            "select * from clientes",
            "select id from clientes where nome = 'email'",
            "select count(*) from clientes",
            "select \"email\" from clientes",
        ] {
            assert_eq!(sql_violation(q, &r), None, "{q}");
        }
    }

    #[test]
    fn renomear_transformar_ou_filtrar_e_recusado() {
        let r = auto();
        for q in [
            "select email as e from clientes",
            "select email e from clientes",
            "select upper(email) from clientes",
            "select email::int from clientes",
            "select id from clientes where email like 'a%'",
            "select id from clientes order by email",
            "select * from clientes c join contatos t on t.email = c.email",
            "with t as (select email x from clientes) select * from t",
            "select * from (select email as x from clientes) s",
            "select id, cpf || '' from clientes",
            "select id from clientes group by cpf",
            "select substr(telefone, 1, 3) from clientes",
        ] {
            assert!(sql_violation(q, &r).is_some(), "{q}");
        }
    }

    #[test]
    fn escrita_que_copia_ou_revela_e_recusada() {
        let r = auto();
        for q in [
            "create table cli(id int, email text)",
            "insert into cli (id, email) values (1, 'a@b.com')",
            "insert into cli values (1, 'a@b.com')",
            "update cli set email = 'novo@x.com' where id = 1",
            "update cli set nome = 'x', email = 'y' where id = 1",
            "alter table cli add column cpf text",
        ] {
            assert_eq!(write_violation(q, &r), None, "{q}");
        }
        for q in [
            "update cli set nome = email",
            "update cli set id = length(email)",
            "update cli set id = id where email like 'a%'",
            "delete from cli where cpf = '123'",
            "insert into copia (x) select email from cli",
        ] {
            assert!(write_violation(q, &r).is_some(), "{q}");
        }
    }

    #[test]
    fn mongo_nao_cita_campo_sensivel() {
        let r = auto();
        assert_eq!(command_violation("db.clientes.find({})", &r), None);
        assert_eq!(command_violation(r#"db.clientes.find({"email": {"$regex": "^a"}})"#, &r).as_deref(), Some("email"));
        assert!(command_violation(r#"db.c.aggregate([{"$project": {"x": "$cpf"}}])"#, &r).is_some());
    }
}

#[cfg(test)]
mod value_tests {
    use super::*;

    #[test]
    fn email_cpf_cnpj_cartao_e_tokens_no_valor() {
        assert_eq!(mask_values("fale com maria@exemplo.com.br hoje").unwrap(), "fale com m***@***.br hoje");
        assert_eq!(mask_values("CPF 529.982.247-25 ok").unwrap(), "CPF *** ok");
        assert_eq!(mask_values("52998224725").unwrap(), "***");
        assert_eq!(mask_values("11.222.333/0001-81").unwrap(), "***");
        assert_eq!(mask_values("cartão 4111 1111 1111 1111 vence").unwrap(), "cartão *** vence");
        assert_eq!(mask_values("4111111111111111").unwrap(), "***");
        assert_eq!(mask_values("123-45-6789").unwrap(), "***");
        assert_eq!(mask_values("AKIAIOSFODNN7EXAMPLE").unwrap(), "***");
        assert_eq!(mask_values(concat!("sk_live_", "abcdefghijklmnop1234")).unwrap(), "***");
        assert!(mask_values("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdEFGH").is_some());
    }

    #[test]
    fn numeros_comuns_nao_viram_falso_positivo() {
        for v in ["12345678901", "1234567890123", "2026-10-10", "R$ 1.234,56", "pedido 99887766", "(11) 98888-7777", "0.123456789", "11111111111"] {
            assert!(mask_values(v).is_none(), "{v}");
        }
    }

    #[test]
    fn resultado_mascara_valor_em_coluna_inocente_so_com_auto() {
        use crate::engine::types::{ColumnInfo, QueryOutcome, ResultSet};
        let mk = || QueryOutcome {
            result_sets: vec![ResultSet {
                columns: vec![ColumnInfo { name: "obs".into(), type_name: "text".into() }],
                rows: vec![vec![Value::String("contato joao@loja.com".into())], vec![Value::String("sem dados".into())]],
                truncated: false,
                affected_rows: None,
            }],
            elapsed_ms: 0,
            messages: vec![],
            reconnected: false,
        };
        let mut o = mk();
        mask_outcome(&mut o, &MaskRules { auto: true, columns: vec![] });
        assert_eq!(o.result_sets[0].rows[0][0], Value::String("contato j***@***.com".into()));
        assert_eq!(o.result_sets[0].rows[1][0], Value::String("sem dados".into()));
        // sem a máscara automática (só colunas nomeadas), o valor passa — é escolha do usuário
        let mut o = mk();
        mask_outcome(&mut o, &MaskRules { auto: false, columns: vec!["cpf".into()] });
        assert_eq!(o.result_sets[0].rows[0][0], Value::String("contato joao@loja.com".into()));
    }

    #[test]
    fn documento_json_mascara_folhas_por_valor() {
        let mut v: Value = serde_json::from_str(r#"{"nota":"ligar p/ ana@x.org","itens":[{"txt":"4111111111111111"}]}"#).unwrap();
        mask_json_tree(&mut v, &MaskRules { auto: true, columns: vec![] });
        assert_eq!(v["nota"], "ligar p/ a***@***.org");
        assert_eq!(v["itens"][0]["txt"], "***");
    }
}
