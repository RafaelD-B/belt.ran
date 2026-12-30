# CLAUDE.md — belt.ran

Guia para agentes que trabalham neste repositório. Leia antes de mexer no código.

## O que é

**belt.ran** é um cliente de banco de dados multi-engine desktop. Nativo, leve (download de 10–15 MB; ~38 MB instalado), com o princípio central
**uma conexão dedicada por aba** — queries rodam em paralelo, cancelamento é real
(out-of-band, direto no servidor) e a sessão reconecta sozinha.

Stack: **Tauri v2** (core Rust) + **React 19 / TypeScript / Vite** (UI) + **Monaco**.
Idioma do produto, dos commits e dos comentários de código: **português (pt-BR)**.

## Comandos

```bash
npm run dev          # UI só (Vite) — sem backend Tauri
npm run qa           # QA visual: App real no navegador, backend Tauri simulado (?lang=pt|en, ?fresh=1)
npm run tauri dev    # app completo (Rust + UI) em modo dev
npm run tauri build  # gera o app/instalador
npm test             # vitest run (frontend) — ~333 casos
npm run build        # tsc + vite build (checagem de tipos + bundle)
cargo test           # (em src-tauri/) testes Rust; alguns exigem serviço local
```

Antes de qualquer commit de release: `npm run build` (tsc limpo) **e** `npm test`
verdes, mais `cargo build` em `src-tauri/`.

## Arquitetura

### Backend (`src-tauri/src/`)
- `commands.rs` — comandos `#[tauri::command]` expostos ao front via `invoke`.
- `engine/driver.rs` — trait **`DbSession`** (`execute`/`ping`/`is_closed`/`cancel_handle`)
  e a função **`connect(profile)`** que despacha por `DriverKind`.
- `engine/<motor>.rs` — um arquivo por engine. Drivers "de comando" (Kafka, Mongo,
  MCP, Redis, DynamoDB) implementam um **DSL dentro do `execute`** em vez de SQL puro.
- Protocolos escritos à mão: MCP JSON-RPC (stdio/HTTP), Redis RESP, **AWS SigV4**
  (sha2+hmac) para o DynamoDB.
- `engine/session.rs` — ciclo de vida da sessão (ping 30s, reconexão, cancel).
- `store.rs` — banco interno **`beltran.db`** (SQLite, na pasta de config do app): histórico
  (`history.rs`) e biblioteca de consultas salvas (`library.rs`). Esquema por migrações em
  `PRAGMA user_version` — para mudar, **acrescente** uma migração no fim de `MIGRATIONS`, nunca edite
  uma publicada. O servidor MCP (`agent/docs.rs`) lê a biblioteca do mesmo banco.

### Frontend (`src/`)
- `types.ts` — tipos centrais, inclusive **`DriverKind`** (fonte da verdade dos engines).
- `catalog.ts` — navegação de objetos (namespaces, tabelas, `selectTopQuery`, prefetch).
- `enginecaps.ts` — capacidades por engine (o que cada motor suporta).
- `dsl.ts` — DSL dos drivers de comando.
- `savedqueries.ts` + `hooks/useQueryLibrary.ts` (biblioteca no `beltran.db` via `librarydb.ts`) e
  `components/QueriesWindow.tsx` (janela Histórico + Salvas). Cadernos (`NotebookView.tsx`) e modo DBA/licença
  estão desligados por chave em `features.ts` — o código fica.
- `sqlhl.ts` — realce de SQL leve (técnica "highlighted textarea": `<pre>` colorido
  atrás de `<textarea>` transparente). Não depende do Monaco.
- `components/` — modais e views. `App.tsx` é o orquestrador (abas, atalhos, estado).
- `hooks/` — lógica reutilizável (`useQueryRunner`, `useConnections`, tabs, etc.).

## Engines (11) — vitrine e suportados

`postgres`, `mysql`, `sqlite`, `sqlserver`, `clickhouse`, `doris`, `mongodb`,
`kafka`, `mcp`, `redis`, `dynamodb`.

**Níveis** (`tier` em `src/engines.ts`): **flagship** = PostgreSQL, MySQL, SQL Server, ClickHouse —
onde concentramos polimento, paridade com os clientes de referência e testes; **supported** = os
demais (conectar, navegar, consultar e cancelar funcionam; ferramentas avançadas podem ser mais
enxutas, sem promessa de paridade). Trabalho de paridade/UX vai primeiro para os 4 de vitrine; **um
engine novo entra como `supported`**, e promovê-lo é decisão de produto. O seletor de conexão mostra
os de vitrine primeiro e os demais sob «Mais engines».

### Adicionar um engine novo

Os **descritores** por engine (label, porta, scheme, ícone, tipos de coluna,
categorias do explorer, caps, família, campos do formulário) já vivem num
**registry único**: `ENGINES: Record<DriverKind, EngineDef>` em `src/engines.ts`. O `Record` é exaustivo, então o compilador (TS strict) exige a
entrada nova — preencher **uma entrada** cobre todos os consumidores (`connstring.ts`,
`enginecaps.ts`, `ConnectionModal.tsx`, `Icons.tsx`, `TableDesigner.tsx`,
`ObjectExplorer.tsx`, `TabBar.tsx`, `NotebookView.tsx`, `App.tsx`).

Fora do registry ficam, **de propósito**, os *specs comportamentais* pesados e a
lógica per-driver (SQL, protocolos) — cada um no seu arquivo:

**TypeScript**
1. `types.ts` — variante em `DriverKind` (fonte da verdade do tipo).
2. `engines.ts` — a entrada nova em `ENGINES` (o compilador exige), com `tier: "supported"`.
3. `catalog.ts` — `selectTopQuery`, `listNamespaces`, `listObjects`, `qualifiedName`,
   prefetch: SQL de metadados per-driver (funções, não mapa).
4. `dsl.ts` — DSL, se for driver de comando (Kafka/Mongo/MCP/Redis/DynamoDB).
5. `monitor.ts` (`MONITOR`), `sessionopts.ts` (`SPECS`), `topology.ts` (`TOPOLOGY`) —
   `Record<DriverKind, …>` de comportamento; preencher se o engine tiver monitor,
   opções de sessão ou topologia.
6. `components/ObjectExplorer.tsx` — `objectMenu` (menu de contexto per-engine) e o
   gating do nó de segurança.

**Rust**
7. `engine/types.rs` — variante no enum `DriverKind`.
8. `engine/mod.rs` — `pub mod <motor>;`.
9. `engine/<motor>.rs` — o driver novo (impl `DbSession`).
10. `engine/driver.rs` — braço no `match` de `connect()`.
11. `commands.rs` — `version_query()` (e qualquer outro `match` por driver).

> O front tem um teste que trava a dispersão: `engines.test.ts` falha se algum mapa de
> **descritor** `Record<DriverKind>` reaparecer fora de `engines.ts`.

## Convenções

- **TS strict** + `noUnusedLocals`/`noUnusedParameters` ligados: nada de import ou
  variável sem uso.
- Menus/opções por engine devem fazer sentido para o engine (ex.: MCP não tem
  host/user; não exiba campos SQL para engines de comando).
- **`App.tsx` está congelado** (`src/appsize.test.ts`, teto em catraca): feature nova vai
  para `hooks/` ou para um componente; ao extrair código do App, baixe o teto.
- Testes acompanham a feature (`arquivo.ts` → `arquivo.test.ts`, vitest).
- Comentários e strings de UI em pt-BR.

## Release (só quando explicitamente pedido)

**NÃO gere builds no CI nem empurre tags sem o usuário mandar.** Quando pedido:

1. Bump da versão em: `package.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml`, e `Cargo.lock` (`cargo update -p beltran` em `src-tauri/`).
2. Entrada nova no `CHANGELOG.md`.
3. Verde: `npm run build` + `npm test` + `cargo build`.
4. Commit `release: X.Y.Z`, tag `vX.Y.Z`.
5. `git push origin main` + `git push origin vX.Y.Z`.

## Ambientes de teste

Cada script sobe containers próprios; `… down` remove.

- `scripts/demo-db/up.sh` e `scripts/demo-mysql/up.sh`: bancos de demonstração.
- `scripts/ha-test/up.sh [mysql|patroni|sqlserver]`: clusters de alta disponibilidade.
- `scripts/kafka-test/up.sh`: Kafka.

Ações irreversíveis externas (push, tag, release) só com pedido explícito.
