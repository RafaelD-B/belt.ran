<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="belt.ran — dachshund logo">
</p>

<h1 align="center">belt.ran</h1>

<p align="center">
  <b>Give your AI agents your databases — not your passwords.</b><br>
  A native database client (a 10–15&nbsp;MB download on macOS and Windows) that doubles as a <b>secure MCP server</b>: Claude Code,
  Codex and friends query the connections you already saved — passwords stay in the
  keychain, production stays read-only, and every agent call is audited.
</p>

<p align="center">
  <i>And for humans, the best client you've used: one connection per tab, cancel that
  actually kills the query, 11 engines — PostgreSQL, MySQL, SQLite, SQL Server,
  ClickHouse, Doris, MongoDB, Redis, DynamoDB, Kafka and MCP.</i>
</p>

<p align="center">
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-Rust%20%2B%20React-bd93f9">
  <img alt="Engines" src="https://img.shields.io/badge/engines-11-50fa7b">
  <img alt="Databases" src="https://img.shields.io/badge/relational%20%C2%B7%20analytical%20%C2%B7%20NoSQL%20%C2%B7%20streaming-50fa7b">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-f1fa8c">
  <img alt="Platforms" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-282a36">
</p>

> **Agents:** `claude mcp add --scope user beltran -- beltran mcp`, create a **Gate** for
> each thing you want to share (or let belt.ran make one from a connection), done. The agent
> never sees your own connections — only Gates, each with its own database user. It gets
> `list_connections`, `list_databases`, `describe` and `query`; the password never leaves the
> keychain, read-only Gates and production reject writes (enforced by the database session itself on Postgres, MySQL, SQLite and
> ClickHouse; by a command guard on the other engines), each call has a timeout that
> **cancels on the server**, and everything lands in an audit log you can browse in the
> **Agent activity** tab.
>
> **First run:** belt.ran opens on a 3-step guide — connect your agent (one click), ask it something,
> try a write and approve it — against a built-in Demo database that agents can use out of the box
> (writes ask for your approval, e-mails come back masked).
>
> **Humans:** each tab owns its connection — queries run in parallel, and **cancel is real
> in every one of the 11 engines** (server-side where the protocol allows: Postgres
> cancel, `KILL QUERY`, SPID, `query_id`, SQLite interrupt, Mongo `killOp`; aborting the
> in-flight request where it doesn't: Redis, Kafka, DynamoDB, MCP), with the session
> reconnecting on its own. Plus a query history and saved-query library your agents can read,
> streaming of millions of rows, in-grid editing, ER diagram, backup, activity monitor and SSH tunnel — in a 38 MB app (10–15 MB download on macOS and Windows).

## Installation

Download the installer for your platform from the
[**Releases**](https://github.com/RafaelD-B/belt.ran-dist/releases) page.

- **macOS:** open the `.dmg` and drag **belt.ran** to Applications. The app is signed
  with a Developer ID and notarized by Apple, so it opens with a double-click.
- **Windows:** run the `.exe` (or `.msi`) installer.
- **Linux (x86_64):** download the `.AppImage`, make it executable (`chmod +x belt.ran-linux.AppImage`)
  and open it — it updates itself. It needs `libfuse2` (on Ubuntu 22.04+: `sudo apt install libfuse2`).
  Prefer a package? Use the `.deb` (`sudo apt install ./belt.ran-linux.deb`) or the `.rpm`; those are
  updated by your package manager. Requirements: **WebKitGTK 2.40 or newer** (the UI uses modern CSS)
  and a **Secret Service** (gnome-keyring, KWallet…) running in your session, because database
  passwords live in the system keyring.

Or run from source (see [Development](#development)).

## Engines: flagship and supported

| Tier | Engines | What it means |
|---|---|---|
| **Flagship** | PostgreSQL · MySQL · SQL Server · ClickHouse | Where we focus polish, parity with the reference clients and testing. |
| **Supported** | SQLite · Apache Doris · MongoDB · Kafka · DynamoDB · Redis · MCP | Connecting, browsing, querying and cancelling work (cancel is real in all 11). Advanced tools (plans, designers, monitors) may be lighter or missing — no parity promise. |

Known gaps on the flagship four will be tracked as issues.

## Why it exists

Current tools fall short on the basics:

| Problem | Cause | How belt.ran solves it |
|---|---|---|
| Giving an AI agent DB access is risky | Pasting credentials into chats / throwaway CLIs | belt.ran is a **secure MCP server**: agents use your saved connections, passwords stay in the keychain, production/read-only reject writes, every call audited |
| Only one query runs at a time | Single connection shared across tabs | **One dedicated connection per tab**, each in its own task |
| Heavy, slow clients | Large runtimes | Tauri: Rust core + lightweight web UI — 38 MB installed, 10–15 MB download on macOS and Windows |
| Connections dropping | Fragile keepalive | Ping every 30 s + transparent automatic reconnection |
| Cancelling a query doesn't work | Cancel queued on the connection itself | **Out-of-band** cancel, real in **all 11 engines** — server-side kill where the protocol allows, in-flight abort where it doesn't; never a fake button |
| No tool spans your polyglot stack | Each client speaks one family | **11 engines in one native client** — relational, analytical, NoSQL and streaming — each with its own explorer, syntax and real cancel |

## Architecture

```
src/                  Frontend (React + TypeScript + Monaco)
  App.tsx             Layout, tabs, shortcuts (F5 / Cmd+Enter)
  catalog.ts          Per-driver metadata SQL (object explorer)
  components/         ObjectExplorer, ResultsGrid (virtualized), ConnectionModal
src-tauri/src/
  engine/
    driver.rs         DbSession trait + CancelHandle (driver abstraction)
    postgres.rs       tokio-postgres (simple_query → multi-statement)
    mysql.rs          mysql_async (multiple result sets, KILL QUERY)
    session.rs        SessionManager: 1 session = 1 connection = 1 tokio task
  commands.rs         Tauri commands (create_session, execute, cancel, …)
```

Main behaviors:

- **F5 / Cmd+Enter** runs the **selection** if there is one, otherwise the whole script.
- Multi-statement scripts return multiple result sets in result tabs.
- Virtualized grid: 10 thousand rows scroll like 10.
- **Object explorer categorized by DBMS**, each engine
  with its native categories:
  - PostgreSQL: Tables, Views, Materialized Views, Foreign Tables, Functions,
    Procedures, Sequences, Types (enum/composite/domain/range), Triggers.
  - MySQL: Tables, Views, Procedures, Functions, Triggers, Events.
- Double click: tables/views/MVs open a `SELECT`; procs/funcs/views/triggers/
  events open the **DDL** (`pg_get_functiondef`, `pg_get_viewdef`,
  `SHOW CREATE …`) in a new tab.
- **Activity monitor** (📊 on the connection): active sessions with state/wait/
  duration and **blocking** chains (who waits on whom), with configurable
  auto-refresh and per-session **cancel query** or **kill** actions
  (`pg_cancel_backend`/`pg_terminate_backend`; `KILL QUERY`/`KILL`).
- **Autocomplete** in the editor: schemas, tables and columns from the active
  connection (preloaded in a query on connect) + SQL keywords; `schema.`
  suggests tables, `table.` suggests columns.
- **Query history** (clock icon at the top of the sidebar, or **⌘Y / Ctrl+Y**): every run
  grouped by day, filtered by connection or by failures, with the full SQL, duration, rows or
  error. Double-click (or Enter) reopens it in a new tab; *Save…* sends it to the library.
  Stored in belt.ran's internal database with no size cap — prune runs older than 7, 30, 90 or
  365 days whenever you want.
- **CSV/JSON export** of the active result set and **copy as TSV**.
- **Grid**: sort by column (numeric when applicable), cell/row selection with
  **Cmd/Ctrl+C**, per-tab configurable row limit (1 thousand / 10 thousand / 100 thousand).
- **Custom context menus** (the webview's native menu is suppressed):
  connection (new query, monitor, refresh, remove), object (SELECT TOP,
  count rows, Script CREATE, copy qualified name), grid (view/copy cell or row,
  export), tabs (close others/all).
- **Cell viewer**: JSON detected and formatted automatically, with a
  formatted/raw toggle and copy (context menu → View).
- **In-grid editing** (tabs opened via "open table", with detected PK): double
  click edits the cell, literal `NULL` becomes null, rows can be marked for
  deletion. **Apply** runs UPDATE/DELETE in a transaction (with automatic
  ROLLBACK on error) and reloads; **Generate script** opens the SQL in a new
  tab for review.
- **Visual execution plan** (⬡ estimated / ⏱ actual): Postgres rendered as a
  tree with cost, rows and time per node (hot nodes highlighted); MySQL as a
  collapsible JSON tree (`FORMAT=JSON`) or text (`EXPLAIN ANALYZE`).
- **Full table CREATE script**: MySQL via `SHOW CREATE TABLE`; Postgres
  assembled from the catalog with columns/defaults/not null, constraints
  (PK, FK, unique, check) and indexes.
- **IntelliSense with aliases** (`FROM orders o` → `o.` suggests columns) and
  snippets (`sel`, `selc`, `ins`, `upd`, `del`, `cte`).
- **Indexes and Keys** as sub-nodes of each table in the explorer.
- **Logical backup (SQL)** per schema/database (context menu): full structure
  in the correct restore order (types → sequences → tables → data → FKs →
  indexes → views/MVs → routines → triggers) and data as batched INSERTs;
  saves to a file or opens in a tab. Restore = "Open SQL file…" on the
  connection + F5. MySQL uses `FOREIGN_KEY_CHECKS=0` and strips `DEFINER`.
- **Security** in the explorer: roles (PG, with attributes) and users (MySQL,
  user@host); double click shows GRANTs; menu with Script CREATE and a
  new-user template in the driver's dialect.
- **Streaming of large results**: a single `SELECT` runs in streaming mode with
  a dedicated connection — Postgres via a server-side cursor
  (`DECLARE`/`FETCH`), MySQL via streaming protocol reads. The first page
  (5 thousand rows) arrives immediately; the grid loads more as you scroll
  (infinite scroll) with real backpressure (capacity-1 channel — the server
  waits for the app to consume). Cancelling freezes whatever was already
  loaded. Multi-statement scripts and DML follow the normal path.

## Use your connections from AI agents (MCP)

belt.ran doubles as a local **MCP server**, so Claude Code, Codex and other agents can
query the databases you choose to expose — no pasting credentials into a chat,
no throwaway Docker container with a database CLI. Register it once:

```bash
claude mcp add --scope user beltran -- /Applications/belt.ran.app/Contents/MacOS/beltran mcp
```

Or skip the terminal: click **Connect** next to Claude Code, Claude Desktop, Cursor or Codex
in the Agents section — belt.ran writes the entry into that client's config (keeping a
`.beltran.bak` of the original).

**Gates, not your connections.** What an agent sees is a **Gate** (sidebar section *Agents*): its
own object, with its own database user, write policy, time limit and expiry. Your day-to-day
connections are invisible to agents. Create one from scratch, or use **Gate from a connection**:
belt.ran shows the SQL, creates a dedicated database user (read-only unless you choose writes;
PostgreSQL, MySQL, SQL Server and ClickHouse), generates the password straight into the
keychain and tests the login. You can give a Gate several databases of the same server — the
agent picks one with the `database` argument (PostgreSQL has no `USE`, so each database gets
its own session) — rotate the password, grant access for an hour, or hit the kill switch.
Each Gate has its own activity view, and a green dot in the sidebar while its agent is working.

- Only Gates are visible to agents.
- Passwords stay in the OS keychain; the agent never sees them.
- **Sensitive data masked for agents** (on by default): columns named like email, SSN/CPF,
  phone, password, token, card, salary… come back as `a***@***.com` — your own grid still
  shows everything. A masked column can only be read as a plain SELECT column: aliasing,
  wrapping it in a function, filtering, joining or ordering by it is refused, so the agent
  can't rename or guess its way to the value. Add more columns per connection.
- **Human approval for writes:** set a Gate's write policy to *Ask for approval* and the
  agent's write waits for you — belt.ran pops up with who is asking, the connection and the SQL:
  **Approve and run** or **Deny** (no answer in 120 s = it does not run). Reads stay on a
  read-only session; only the approved write runs on a separate writable one.
  Outside free-write mode a **stricter agent guard** applies (MySQL executable comments,
  `set_config`/GUC tricks, `DO` blocks, `dblink`, killing sessions, `EXEC`, Mongo checked on
  the parsed command, every MCP `call`…), reads are limited to **one statement per call**, and
  on Postgres/MySQL the session is re-asserted read-only before every read.
  *Limits, honestly:* engines without a database-level read-only mode (SQL Server, Doris,
  MongoDB, Redis, Kafka, DynamoDB, MCP) rely on that guard alone; and an agent that can run
  shell commands as your OS user could tamper with belt.ran's local files, approvals
  included. For production, also give the connection a database role that can only read.
- **Production** and **read-only** Gates reject writes from agents. On Postgres,
  MySQL, SQLite and ClickHouse the session itself is opened read-only, so the database
  refuses writes even when SQL slips past the text guard (e.g. a CTE with `DELETE`). SQL
  Server, Doris, MongoDB, Redis, Kafka, DynamoDB and MCP have no equivalent session
  mode; there a per-command guard blocks writes.
- Cancelling a request in the agent cancels the query like the Cancel button does in
  the app — **on the server** where the protocol allows (Postgres, MySQL, SQL Server,
  ClickHouse, Doris, SQLite, MongoDB), aborting the in-flight request elsewhere.
- **Time limit per Gate** (default 60 s, set in the Gate form): past it,
  the agent's query is cancelled on the server — no runaway query left on production.
- **Live view + kill switch:** while an agent runs a query, belt.ran shows it (connection,
  elapsed time, SQL, which agent) with a **Cancel** button that stops it on the server.
- **Audit log:** every `query`, `describe`, `list_docs` and `read_doc` an agent runs — connection, SQL, outcome
  (ok, error, write blocked, timed out, cancelled), rows, time and which agent — shows
  up in the **Agent activity** tab (command palette, or click a Gate).
  Stored only on your machine.

Four tools: `list_connections`, `list_databases`, `describe` (inspect a connection's schema — objects,
or a table's columns — without the agent guessing metadata SQL per dialect) and `query`
(SQL, or the engine's command syntax for MongoDB, Redis, Kafka, DynamoDB and MCP —
described to the agent automatically).

**Team runbooks for agents (opt-in).** Saved queries live in belt.ran's internal database
(`beltran.db`, next to the query history), and the MCP server reads the same database. Tick
**Agents can read** in *Saved queries* and the agent also gets `list_docs` (with a text
`filter`) and `read_doc`: it sees your library as paths like `Reports/Top customers.sql`,
with each query's connection (`conn=<name>`), tags and description, and runs them with
`query`. Read-only, limited to the library, and every call is in the audit log.

**Production through runbooks only.** Tick *The agent only runs the team's runbooks* on a
Gate and free SQL is refused there: the agent can only `run_doc` saved queries
your team tagged **`agent`** in the library, filling their `:name` params (escaped as literals).
The team decides which queries are safe; the agent just uses them — with write approval,
masking and the audit log still in force.

Platform notes: on **Linux**, passwords come from the Secret Service (gnome-keyring,
KWallet…), so it must be running and unlocked in your session. On **Windows**,
`beltran mcp` talks over the pipes the MCP client opens; running it by hand in
`cmd.exe` prints nothing, which is expected for the GUI binary.

## Development

You need Node 22, stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
for your system. From the root of the clone:

```sh
npm install
npm run tauri dev
```

### Engine integration tests

They run against disposable containers:

```sh
docker run -d --name beltran-pg -e POSTGRES_PASSWORD=beltran -p 15432:5432 postgres:16-alpine
docker run -d --name beltran-my -e MYSQL_ROOT_PASSWORD=beltran -p 13306:3306 mysql:8.4
cd src-tauri && cargo test --test engine
```

They cover: multi-statement on both drivers, server-side cancellation,
parallelism across sessions, truncation at `max_rows` and error propagation.

## Security

The [threat model](docs/threat-model.md) says what is enforced by the database, what is enforced by
belt.ran and what is not protected. To report a vulnerability, see [SECURITY.md](SECURITY.md).

- **TLS** per connection (rustls): disabled, `require` (accepts self-signed —
  libpq semantics, covers RDS/cloud) or full CA+hostname verification.
- **Passwords in the macOS Keychain** — never on disk; older profiles with a
  password in localStorage are migrated automatically on first boot.

## Productivity

- **Persistent workspace**: tabs, SQL and limits survive closing the app;
  sessions reconnect on their own at boot.
- **Command palette** (⌘K) VSCode-style: fuzzy search with highlighting,
  commands by category, recents and keyboard navigation — also finds saved queries.
- **Saved queries** (bookmark icon at the top of the sidebar): nestable folders, tags,
  favorites, description and versions; Recent/A–Z/Manual ordering (drag to reorder) and
  dragging into folders, with the full SQL in a preview pane. Kept in belt.ran's internal
  database; on first launch the old folder library (`~/Documents/belt.ran`) is imported
  automatically and the folder is left as it was.
- ⌘T new tab, ⌘W close tab. Tabs are named after the table they query (`orders`, not
  `Query 12`); a ▶ next to each statement runs just that one.
- **Desktop-style interface**: system font and compact density, hover tooltips on
  every button, and four themes — belt.ran (dark), **Graphite** (a mid-tone gray), Light and
  High contrast — or follow the system.
- **SQL formatter** (⇧⌘F or the ≡ button) in the driver's dialect.
- **Result filter** in the grid (client-side, all columns).
- Scripts with **DELIMITER** (MySQL routines) are split and executed in
  batches automatically — backups restore with a single F5.

## Visual tools and data

- **ER diagram** per schema: tables + FKs, draggable nodes, highlighted FK columns.
- **CSV import** into a new table: type inference, empty→NULL, up to 200
  thousand rows in batches.
- **Table designer**: columns/types/PK/auto-increment with a DDL preview;
  generates the CREATE in a tab for review.
- **Monitor**: Sessions (with an activity sparkline), Locks, **Table sizes**
  and **Top Queries** (pg_stat_statements / performance_schema).
- **SSH tunnel** per connection: the system's `ssh -N -L` (keys/agent), tunnel
  reused per bastion+target, applied to sessions, streams and cancel.
- Tabs with **drag & drop**, colors and browser-style groups.

## Build and distribution

```sh
npm run tauri build   # macOS: belt.ran.app + .dmg · Windows: .exe/.msi · Linux: .AppImage/.deb/.rpm
                      # (output in src-tauri/target/release/bundle/)
```

On Linux the build needs the Tauri system packages (`libwebkit2gtk-4.1-dev libgtk-3-dev
libayatana-appindicator3-dev librsvg2-dev patchelf libdbus-1-dev`; see `.github/workflows/release.yml`).
Releases are built for macOS (Apple Silicon), Windows and Linux (x86_64).

## Known limitations
- Values are returned as text (simple protocol).
- Windows installers are not code-signed yet (SmartScreen may ask for confirmation).
- Linux builds are new: x86_64 only, and the `.deb`/`.rpm` do not update themselves (only the AppImage
  does). Sizes (measured on an arm64 Ubuntu 22.04 build): `.deb`/`.rpm` ≈ 17 MiB, AppImage ≈ 89 MiB
  (it bundles its libraries) — so the 10–15 MB download figure is macOS/Windows only.

## Roadmap (phase 2+)

- Keychain, TLS/SSH tunnel, streaming of huge results with pagination, activity
  monitor (sessions/locks), visual execution plan, CSV/JSON export, in-grid
  data editor, query history.

## License

[MIT](LICENSE) — Copyright © 2026 Rafael Duarte Beltran.
