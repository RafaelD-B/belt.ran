# Changelog

Todas as mudanças relevantes do belt.ran. Formato baseado em
[Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/); versionamento
[SemVer](https://semver.org/lang/pt-BR/).

## [Não lançado]

### Alterado
- O belt.ran passa a ser distribuído sob a licença **MIT**.

### Corrigido
- **«database is locked» na primeira abertura:** o banco interno podia falhar quando o app e o servidor MCP o criavam ao mesmo
  tempo. A troca para WAL agora espera a outra conexão terminar.

### Segurança
- Dependências atualizadas para versões com correções de segurança, entre elas TLS (`rustls` 0.23), SQLite e Vite.

## [0.30.0] — 2026-12-05

### Adicionado
- **Janela «Consultas» (Histórico + Salvas)**, aberta pelos ícones de relógio e marcador no topo da barra lateral, pela paleta
  ou por **⌘/Ctrl+Y**: filtros à esquerda, lista no meio e o SQL completo com realce à direita; duplo-clique ou Enter abre numa
  aba nova. Histórico agrupado por dia, com filtro por conexão e por falha; Salvas com pastas, favoritas, tags e versões.
- **Banco interno `beltran.db`** (SQLite, na pasta de config do app) para o histórico e a biblioteca de consultas salvas: sem o
  teto de 200 do histórico, sobrevive a reinstalar e permite apagar as execuções mais antigas que 7/30/90/365 dias. Na primeira
  abertura, a biblioteca em pasta (`~/Documents/belt.ran`) e o histórico antigo são importados; a pasta fica intacta.
- **Agentes leem a biblioteca do banco:** `list_docs`, `read_doc` e `run_doc` continuam com o mesmo contrato (caminhos como
  `Relatórios/Top clientes.sql`), agora vindos do banco interno.
- **Tema Grafite**, um cinza neutro entre o escuro e o claro (editor incluso).
- **Dicas ao passar o mouse** em todos os botões (o macOS não mostrava a dica nativa no app).
- **MongoDB:** `mongodb+srv` (Atlas), script de várias linhas, `use <banco>` que troca o banco da aba, realce próprio do shell e
  erro de conexão explicado — uma linha por servidor, e o caso do Atlas recusando o IP identificado.
- **Explorer:** triggers aninhados na tabela (pasta «Triggers»); endereço da conexão em cinza ao lado do nome.
- **▶ ao lado de cada comando** no editor, que roda só aquele comando.

### Alterado
- **Interface de desktop neutra:** fonte do sistema na interface (a JetBrains Mono fica no código e nos dados), densidade compacta
  abas numa linha só com «»N» para as que não cabem, cabeçalhos de painel padronizados, abas secundárias
  sublinhadas, listas planas no lugar de cartões e títulos sem caixa-alta.
- **Abas com o nome do objeto** que consultam (`pedidos`, não «Consulta 12»), numeradas quando repetem.
- **Tema claro com mais contraste** e ícones de objeto redesenhados (coleção do Mongo com ícone próprio).
- **Configurações, conexão, biblioteca e monitor** mais compactos; erros com barra lateral em vez de caixa vermelha.
- **Resultados ficam escondidos até a primeira execução** (o editor ocupa a aba inteira); painéis de baixo da barra lateral
  redimensionáveis.
- **Grid:** tipo de cada coluna com o nome SQL de cada SGBD (também ao abrir tabela) e largura que conta o tipo.

### Removido
- **Cadernos** desligados (`NOTEBOOKS_ENABLED`): somem da barra lateral, da paleta e da biblioteca; abas já abertas seguem
  funcionando.
- **Modo DBA e licenciamento** desligados (`DBA_ENABLED`, `LICENSING_ENABLED`) enquanto estão em revisão: somem das
  Configurações e o modo fica desligado.
- Painéis «Histórico» e «Salvas» da barra lateral (foram para a janela «Consultas»).

### Corrigido
- **«Gate a partir de uma conexão»** funciona com MySQL/SQL Server sem banco fixo.
- **Erro na árvore de conexões** numa linha curta (o texto inteiro no tooltip e no clique), em vez do texto cru cortado.

## [0.29.0] — 2026-12-02

### Adicionado
- **Modo DBA: Topologia de alta disponibilidade** (exige a licença «dba»; o Insights segue livre). Licença offline assinada
  (Ed25519), ativada em Configurações → Licença.
  - **Mapa do cluster por engine:** quem escreve à esquerda, réplicas à direita (linha cheia = síncrona, tracejada = assíncrona,
    vermelha = fora), cada nó com os fatos no vocabulário do motor e a ação principal; a tabela continua a um clique. Cobre MySQL
    Group Replication / InnoDB Cluster (com ClusterSet e Routers) e source/replica clássico, SQL Server Always On (uma faixa por AG)
    e PostgreSQL com Patroni (campo «API do Patroni» no perfil).
  - **Vigia em segundo plano:** checa cada cluster a cada 30 s e avisa failover, nó que caiu ou voltou, atraso acima do limite,
    slot segurando WAL e gravação travada no AG. Histórico de atraso por nó (15 min a 24 h) e saúde de backup (msdb, WAL, binlog).
  - **Ações guiadas, com confirmação pelo nome do nó** e o «Agora → Depois» de cada nó: tornar primário, switchover, failover e
    failback do Always On (esperando a sincronização), recuperar réplica (Patroni, Group Replication, Always On), modo
    síncrono/assíncrono, parâmetros e restart nó a nó pelo Patroni, editor do pg_hba e slots de replicação (criar e remover).
- **Conexão MySQL: opção «Autenticação legada (mysql_old_password)»**, desligada por padrão, para servidor antigo (≤ 5.6) que exige
  o login legado. O erro do driver agora é explicado e aponta a opção ou a troca da senha para o formato atual.

### Alterado
- **Fonte JetBrains Mono em todo o app** (interface, editor e dados), no lugar da Miriam Libre.
- **Ícones SVG** no lugar dos caracteres de texto (▸ ▾ × ＋ ⤢ ⏻ ⇆ …) que mudavam de fonte para fonte.
- **Interface mais enxuta:** barra da consulta em uma linha (ações secundárias discretas, só ícone em janela estreita); zoom e fonte
  do editor num botão «Aa» no rodapé; gate de agente em uma linha na barra lateral; «Cadernos» começa recolhido.
- **Grid:** largura da coluna pelo conteúdo e números alinhados à direita (o alinhamento numérico não funcionava antes).
- **Atividade dos agentes:** «Quando» curto (só a hora para hoje, «ontem»), filtro sem conexão repetida, gráfico mais baixo.

### Corrigido
- **Aviso de atualização insistente:** o «depois» passa a valer para aquela versão (só uma versão mais nova volta a avisar), em vez
  de reaparecer a cada abertura do app.

## [0.28.2] — 2026-11-08

### Corrigido
- **«Gerar script» e «Aplicar» do grid não erram mais a tabela em SELECT com JOIN.** Antes, a aba aberta pelo explorer guardava a
  tabela de origem mesmo depois de reescrita com JOIN, e a chave e as colunas eram casadas pelo nome (`id` de duas tabelas, ou `AS`,
  levavam ao UPDATE errado). Agora o app pergunta ao servidor de qual tabela e coluna vem cada coluna do resultado (PostgreSQL, MySQL e
  SQL Server; nos demais, lê `alias.coluna` do SQL). Só pode ser editada a tabela com a chave primária inteira no SELECT; se houver mais
  de uma, o app pergunta qual. As colunas das outras tabelas e as expressões ficam só leitura, e num JOIN o grid gera só UPDATE.
- **Aprovação do Gate com diff grande:** um UPDATE de muitas colunas empurrava o botão «Aprovar e executar» para fora da janela. O
  modal agora tem altura máxima e o antes → depois rola dentro da própria caixa.

## [0.28.1] — 2026-10-21

### Corrigido
- **Trocar de banco no PostgreSQL voltou a valer para o SELECT.** O seletor de banco reconectava a aba, mas o SELECT simples roda por
  stream, numa conexão própria que usava o banco do perfil: o rótulo mostrava o banco novo e o resultado vinha do antigo. O stream
  agora usa o banco da aba.
- **Gate sem banco fixo acessa os outros bancos do servidor.** Um Gate de PostgreSQL (e MySQL, SQL Server, ClickHouse, Doris) com o
  banco em branco ficava preso ao `postgres`; para usar outro era preciso digitar o nome no Gate. Agora o agente escolhe qualquer banco
  (o limite é o usuário do Gate) e `list_databases` pergunta ao servidor quais existem. Gates criados pelo assistente continuam presos
  aos bancos onde os GRANTs foram feitos, e o assistente grava o banco efetivo no Gate.

## [0.28.0] — 2026-10-10

### Adicionado
- **Proteção contra injeção de prompt por dados** (`agent/inject.rs`, `objects.rs`). Por padrão, todo resultado entregue ao agente tem
  caracteres invisíveis removidos (bloco «tag» do Unicode, largura zero), células com mais de 2000 caracteres cortadas, células que parecem
  instruções para uma IA (en/pt/es) sinalizadas ao agente, na auditoria (`flags`) e num alerta na barra lateral, e a nota «dados não
  confiáveis». Opcionais por Gate: **objeto-isca** (citar a isca desliga o Gate na hora), **ler com aprovação** (toda consulta espera uma
  pessoa) e **lista de objetos permitidos** (`allowObjects`, também esconde o resto do `describe`; conferida pelo texto da consulta). O
  assistente de IA do app recebe a mesma higiene.
- **Aprovações assinadas e `gates.json` selado** (chave no cofre do SO): um processo do mesmo usuário não consegue mais se autoaprovar nem
  afrouxar um Gate; «Confiar neste arquivo» no painel Agentes. **Máscara por valor** (e-mail, CPF/CNPJ, cartão, SSN, JWT, chaves de API).
- **Modelo de ameaça** (`docs/threat-model.md`), em rascunho para revisão.
- **Plano de execução em grafo** (PostgreSQL, MySQL, SQL Server e ClickHouse). Árvore da raiz para as folhas, com a espessura da
  aresta proporcional às linhas, a cor do operador mostrando onde o tempo (plano real) ou o custo (estimado) é gasto, selos de
  varredura completa, spill e estimativa fora (≥10×), painel de detalhes por operador, zoom/arrastar, «Enquadrar» e recolher/expandir
  subárvores. Cada engine tem um adaptador para um modelo único (`plangraph.ts`): JSON, XML do showplan, texto do `EXPLAIN ANALYZE` do
  MySQL e árvore do ClickHouse (inclui granules lidos/total). A lista antiga continua em «Lista».
- **Linux (x86_64) volta a ser plataforma de release.** O workflow de release passa a gerar `.AppImage`
  (se atualiza sozinho), `.deb` e `.rpm` num runner `ubuntu-22.04`, com cópias de nome estável
  (`belt.ran-linux.*`) e checksums no `SHA256SUMS.txt`. O site detecta o Linux e oferece o AppImage com
  as instruções (`chmod +x`, `libfuse2`, `apt install ./….deb`, Secret Service); antes, quem não era Mac via
  o instalador do Windows. Requisitos: WebKitGTK 2.40+ e um Secret Service (gnome-keyring, KWallet) rodando.
  O CI passa a rodar também os testes unitários do Rust no Linux (`cargo test --lib`). Tamanhos medidos: `.deb`/`.rpm`
  ≈ 17 MiB, AppImage ≈ 89 MiB. A perna Linux do release é `continue-on-error` no 1º release (não bloqueia macOS/Windows).
- **Metadados do pacote**: categoria «Ferramentas de desenvolvimento» e descrição (menu do sistema, `.deb`/`.rpm`).
- **SQL Server: plano de execução visual.** Estimado (`SHOWPLAN_XML`, não executa) e real (`STATISTICS XML`) na árvore do
  plano, com custo, linhas estimadas/reais, predicados, varredura completa em destaque, índices sugeridos e avisos; a aba
  Estatísticas mostra leituras lógicas/físicas, CPU e tempo (SQL Server 2016 SP1+).
- **Gates com vários bancos.** O agente escolhe o banco com o argumento `database` (`query`/`describe`) e lista as opções com
  `list_databases`; só vale um banco da lista do Gate. No PostgreSQL (que não tem `USE`) cada banco ganha a própria sessão.
  A auditoria registra o banco.
- **Assistente de Gate**: política de escrita (só leitura / pedir aprovação / escrita livre — o usuário de banco gerado ganha
  DML quando a política permite), bancos extras e **modelos** (Analista, Suporte, Desenvolvedor, Personalizado).
- **O que o agente enxerga**: abre uma sessão com a credencial do Gate e lista bancos, tabelas e colunas, marcando as mascaradas.
- **Aprovação de escrita com prévia**: quantas linhas o `UPDATE`/`DELETE` atinge e o antes → depois, calculados com `SELECT`s numa
  sessão somente leitura (PostgreSQL, MySQL, SQLite, ClickHouse); o pedido agora diz em qual banco a escrita roda.
- **Atividade dos agentes**: filtro por banco, coluna `database` no CSV e linha do tempo das últimas 24 h (bloqueios e erros em vermelho).
- **Barra lateral dos agentes**: bolinha verde pulsante enquanto o agente trabalha (query em andamento ou chamada nos últimos
  30 s) e **alerta de comportamento estranho** (3 bloqueios seguidos, 90% do limite por hora, rajada) com atalho para desligar.
- **Temas**: Alto contraste e «Sistema» (segue o claro/escuro do SO ao vivo); foco de teclado visível e `prefers-reduced-motion`.
- **Luz azul reduzida**: véu quente com 3 intensidades, sempre ou só à noite (19h–7h), nas Configurações.
- **Menu do Gate**: «Escrita do agente» (trocar a política na hora) e «O que o agente enxerga».
- **MCP**: o servidor recusa argumento desconhecido (antes ignorava `database` em silêncio e devolvia dados do banco errado).

### Alterado
- **Tema claro com mais contraste**: painéis distintos do conteúdo, bordas visíveis, texto ≥ 7:1 e cores semânticas ≥ 4,5:1;
  editor, ícones dos engines e placeholders ajustados. O tema escuro também ganhou correções (itens selecionados, textos esmaecidos).
- **Site (belt-ran.com) e README em dia com o produto**: o «download de 10–15 MB» agora diz que vale para macOS e Windows
  (no Linux o `.deb` tem ≈ 17 MiB e o AppImage ≈ 89 MiB); a seção de agentes fala de Gates (no lugar do antigo «Acesso para
  agentes» por conexão), aprovação com prévia e assinada, máscara por valor, proteção contra injeção de prompt nos dados,
  tempo limite por chamada e o guia de 3 passos com o banco Demo; o plano de execução em grafo aparece para os 4 de vitrine.
- README, RFC e TDD do Teams descrevem Gates (não mais «Agent access» por conexão); novo RFC 0002 (credenciais de agente do time).

### Corrigido
- **Assistente de IA do app executava escrita**: o `run_query` só conferia se o texto começava com `SELECT`/`WITH`, na sessão de leitura e
  escrita do usuário (`WITH d AS (DELETE … RETURNING *) SELECT …` passava). Agora usa a guarda estrita dos agentes e a máscara automática.
- **Plano do SQL Server perdia a árvore abaixo de Sort/Hash Match**: o operador vinha depois de `MemoryFractions` e era confundido com ele.
- **Menu de Configurações**: os botões segmentados (luz azul, idioma) vazavam da barra lateral estreita; agora quebram de linha.
- **Explorer**: clicar numa tabela não abre mais o painel de propriedades (continua em «Propriedades», no menu de contexto), e a árvore
  ganhou rolagem horizontal para os nomes longos.
- **AppImage: o comando do MCP apontava para um caminho que some.** Dentro de um AppImage o executável
  fica num ponto de montagem temporário; «Conectar agentes» e o `claude mcp add` mostrado no app
  registravam esse caminho, que deixava de existir ao fechar o app. Agora usa o caminho do próprio
  `.AppImage` (`$APPIMAGE`).
- **Atualização em instalações por `.deb`/`.rpm`**: o app não tenta mais trocar o próprio binário (quem atualiza
  é o gerenciador de pacotes); o botão vira «Baixar» e abre a página da versão nova.
- **ClickHouse: vários SELECTs no mesmo batch** (a interface HTTP aceita um statement por requisição; o driver divide e roda em
  sequência).
- **A escolha da política de escrita do Gate «sumia»**: o seletor encolhia a altura zero dentro do modal.

### Interno
- ~+500 testes (módulos antes sem cobertura, `catalog.ts`, MongoDB, Kafka, temas, Gates) e testes de integração contra
  PostgreSQL/SQL Server reais; auditores de contraste e de layout do QA (`scripts/qa/`).

## [0.27.0] — 2026-10-08

### Alterado
- **O estilo dos cadastros (conexão e Gate) vale para o resto do app.** Peças compartilhadas
  (cabeçalho com ícone, seções, engines em cartões, botões segmentados, cartões de escolha com
  explicação): **Configurações** (tema em cartões com amostra, idioma em botões, modo DBA como
  interruptor com a explicação visível), **Time** (membros com avatar e papel, código do convite em
  destaque, política dos Gates compartilhados em botões), **Designer de tabela** (cada coluna é um
  cartão com `PK`/`NULL`/`AUTO`) e os assistentes de Importar CSV, Backup, Permissões, Sessão e Diff
  de schema (cabeçalho com ícone).
- **Cadastro de Gate** com seções, ambiente em botões coloridos, engines em cartões com ícone e a
  política de escrita em três cartões (somente leitura / com aprovação / leitura e escrita); em
  produção a escrita livre fica desabilitada. O assistente «Gate a partir da conexão» lista as
  conexões como cartões com ícone, host, porta e ambiente.

### Corrigido
- **Grid sem rolagem horizontal com muitas colunas**: no layout empilhado (o padrão com mais de um
  resultado) o grid crescia até a largura do conteúdo e era cortado. As setas ←/→ agora rolam a grade
  junto com a célula selecionada.
- **Botão «Exportar» que sumia**: com um comando sem linhas (INSERT, SET, DDL) na frente de um
  SELECT, a barra de resultados (exportar, editar, comparar, gráfico) desaparecia. Agora basta
  qualquer resultado ter colunas, e o resultado ativo passa a ser o primeiro com dados. A barra quebra
  de linha em painel estreito em vez de cortar os botões.


## [0.26.0] — 2026-10-07

### Adicionado
- **Gates: o agente enxerga só objetos próprios, não as suas conexões.** Antes, ligar «Acesso para
  agentes» numa conexão dava ao agente o seu login. Agora o servidor MCP (`beltran mcp`) lê só **Gates**
  (`gates.json`): um papel («analista-leitura»), um destino, uma **credencial própria** (Keychain) e a
  política do agente (escrita, máscara, tempo limite, só-runbooks). Seção **«Agentes»** no explorador:
  criar vários Gates, duplicar, editar, ligar/desligar, excluir, ver a atividade de cada um e exportá-la
  em CSV. Os Gates antigos são **migrados sozinhos** na primeira abertura (mesma política; a senha do
  perfil é copiada e o Gate fica marcado «credencial herdada» — troque por um usuário só-leitura).
- **«Gate a partir da conexão»**: o belt.ran cria um **usuário de banco só com leitura** (PostgreSQL,
  MySQL, SQL Server e ClickHouse), com a senha gerada direto no Keychain — você nunca a vê. Mostra o SQL
  antes, desfaz se algum passo falhar e testa o login novo. Também **troca a senha** do usuário criado.
  Esta é a barreira real: a guarda de texto do belt.ran é uma segunda camada.
- **Botão vermelho «Revogar todos os agentes»**: desliga todos os Gates, cancela o que está rodando no
  banco, nega as escritas esperando aprovação e, se você pedir, remove os usuários que o belt.ran criou.
- **Prazo e limites por Gate**: «dar acesso por 1 hora / 24 horas» (o Gate some sozinho no fim) e tetos
  de chamadas e de linhas por hora, contados no log de auditoria — valem para todos os agentes juntos.
- **Gate por agente**: restringe um Gate a certos clientes MCP (por exemplo só o Cursor). O nome é
  informado pelo próprio cliente: organiza quem usa o quê, não é uma barreira de segurança.
- **Auditoria das chamadas recusadas**: chamar um Gate inexistente, desligado, expirado ou restrito a
  outro agente agora aparece no log, com o motivo.
- **Teams (protótipo, atrás de flag)**: convite por código/link, conexões compartilhadas sem segredo e
  **política do time sobre Gates** — um teto que o membro só pode endurecer; cada pessoa usa o próprio
  login de banco. Nuvem simulada: nada sai da máquina. RFC e TDD em `docs/`.
- **O agente é a primeira tela.** Na primeira execução o belt.ran abre na aba «Atividade dos agentes»
  com um **guia de 3 passos** — conectar o agente (um clique para Claude Code, Claude Desktop, Cursor e
  Codex), pedir uma consulta e tentar uma escrita para ver a aprovação — com prompts prontos para
  copiar. Cada passo se marca sozinho (cliente conectado; qualquer chamada no log; escrita que passou
  pela aprovação). O guia reaparece pelo botão «Guia inicial» e abre sozinho enquanto nenhum agente
  chamou.
- **Banco de demonstração em arquivo, aberto ao agente.** A conexão Demo deixa de ser `:memory:` (o
  servidor MCP roda em outro processo e veria um banco vazio): é um SQLite em
  `<pasta de config>/demo.sqlite` (`customers`, `products`, `orders`, criado pelo backend e idempotente),
  e um **Gate** de demonstração com **escritas sob aprovação**. O e-mail chega ao agente mascarado.
  Se o arquivo não puder ser criado, cai no `:memory:` antigo (sem acesso de agente).

### Alterado
- **«Acesso para agentes» saiu do formulário de conexão** — passa a ser o Gate. A aba «Agentes» é
  global e deixou de ser uma «aba de conexão» (herdava o chip e o ícone do primeiro perfil da lista).
- **Servidor MCP**: sem `gates.json` não há nenhum Gate; abrir o belt.ran uma vez migra os antigos. O
  vigia do servidor derruba as sessões de Gates desligados/expirados em até 3 s.
- **Engines de vitrine e engines suportados.** PostgreSQL, MySQL, SQL Server e ClickHouse passam a ser
  os engines de **vitrine** (onde concentramos polimento, paridade e testes); os outros sete (SQLite,
  Doris, MongoDB, Kafka, DynamoDB, Redis, MCP) são **suportados**: conectar, navegar, consultar e
  cancelar funcionam, com ferramentas avançadas mais enxutas e sem promessa de paridade. O seletor de
  conexão mostra os de vitrine primeiro e os demais sob «Mais engines»; `tier` no registry
  (`src/engines.ts`); README, site e `CLAUDE.md` descrevem os dois níveis. Um engine novo entra como
  «suportado».

### Corrigido
- **Modo edição com vários SELECTs**: gerava sempre a edição da primeira consulta. Agora usa o SELECT do
  resultado ativo; depois de aplicar, recarrega só ele (antes reexecutava todos os comandos do texto);
  trocar de resultado desliga a edição do outro. Se não der para saber qual comando gerou o resultado, avisa
  em vez de editar a tabela errada. A detecção também ignora subconsultas e textos com «from».
- **Trocar de banco no PostgreSQL/SQL Server**: um Executar durante a troca rodava na sessão antiga (banco
  errado) enquanto a tela já mostrava o novo. Agora espera a sessão nova; o rótulo mostra o banco que o
  servidor confirmou; a sessão antiga é fechada (vazava uma conexão por troca); com transação aberta pede
  confirmação e, com query rodando, recusa a troca.
- **Escrita aprovada não era cancelada ao desligar o Gate**: uma escrita SQLite é síncrona e prendia o
  temporizador do servidor. O vigia agora roda numa thread própria.

### Docs
- **Corrigida a afirmação «~8 MB»** (README, site, imagens de compartilhamento, rascunho do Show HN):
  era falsa. Medido na 0.25.0: download de 10–15 MB (`.exe` 9,65 MiB, `.msi` 13,8 MiB, `.dmg` 15,15 MiB)
  e 38 MB instalado. Removido também «abre num piscar» (tempo de abertura nunca foi medido).

## [0.25.0] — 2026-10-04

### Corrigido
- **Botão «Exportar» sem o glifo quebrado**: o rótulo usava `⭳` (U+2B73), que não existe na fonte da
  interface nem em várias fontes do sistema e aparecia como um quadradinho; agora usa o ícone próprio.
- **«Sobre» não lista mais o Dracula Theme** nos avisos de terceiros (o tema foi removido).
- **Autocomplete acompanha o DDL**: um `CREATE`/`DROP`/`ALTER` de tabela, view ou schema
  atualiza o catálogo na hora (a tabela nova já é sugerida) e o belt.ran relê do servidor só
  o schema afetado em segundo plano. Antes o catálogo só era carregado ao conectar e o objeto
  criado na mesma sessão não aparecia. O «Atualizar» do explorer também relê o catálogo.
- **Catálogo de bancos grandes**: a carga única era cortada em silêncio em 50 mil colunas
  (tabelas faltando no autocomplete); ao bater no teto, passa a carregar schema a schema.
- **Conectar mais devagar em banco remoto**: conectar uma aba disparava a carga completa do
  catálogo duas vezes (na aba e no explorador) e a 1ª query da aba esperava atrás dela. Agora há
  uma carga só, no explorador, e as FKs entram depois, sem segurar tabelas e colunas.
- A leitura/gravação de senha no Keychain deixa de rodar na thread principal da interface.
- **Conectar a um host que não responde** (VPN caída, firewall que descarta pacotes) não
  pendura mais a aba por ~75 s: Postgres, MySQL/Doris, SQL Server, ClickHouse e Redis
  desistem em 20 s com «timed out connecting to host:porta — check the network, VPN or
  firewall». Vale também para «Testar conexão», reconexão automática e streaming de SELECT.
- **Janela menor / troca de monitor**: as larguras do explorer, das abas verticais e
  da IA passam a caber na janela — a área do editor/grid tem mínimo garantido e os
  painéis cedem espaço (e voltam ao tamanho preferido na janela grande). O grid não
  fica mais cortado à direita, sem conseguir rolar até a última coluna.
- **Zoom da interface nativo do webview** (no lugar do CSS `zoom`): fim do borrado/
  desalinhado ao mover entre monitores de escala diferente; clique e arraste certos
  com zoom. O editor acompanha o zoom da interface.
- **A janela lembra posição e tamanho** e, ao abrir ou trocar de monitor, encolhe e
  se reposiciona para caber na área útil da tela.
- Barra do editor em área estreita mostra só os ícones (não quebra em várias linhas).

### Alterado
- **Executar numa aba desconectada conecta direto** quando a escolha é óbvia (a conexão da
  própria aba ou a única compatível), igual ao atalho de teclado; o seletor só aparece quando
  há ambiguidade de verdade. Antes o botão sempre abria um menu.
- **«Conectando a «conexão»… N s» com Cancelar**: enquanto a aba abre a conexão (também ao abrir
  aba nova), a área de resultados mostra o tempo correndo — e, depois de 8 s, sugere conferir
  rede/VPN/firewall — em vez de «Aba desconectada». Cancelar desfaz a tentativa: a sessão que
  chegar depois é fechada e nada roda.
- **Ícones próprios no lugar dos emojis do sistema** (abas, explorer, erros, biblioteca,
  textos da interface); o dachshund do logo é o ícone dos agentes.

### Removido
- **Temas**: ficam só o **belt.ran** (padrão) e o **Claro**. Quem usava um tema
  removido passa automaticamente para o mais próximo (Gelo e Solarized Light → Claro;
  Dracula, Escuro clássico, Nord, Solarized Dark, Monokai e Gruvbox → belt.ran).

### Adicionado
- **`SHA256SUMS.txt` em cada release**: o workflow de release passa a gerar o SHA-256 de todos os
  instaladores (`.dmg`, `.exe`, `.msi`, nas versões de nome versionado e de nome estável) e a publicá-lo
  no repositório de distribuição, para conferir o arquivo baixado — importante no Windows, onde o
  instalador ainda não tem assinatura de código. O site ganha o bloco «Confira o download».
- **Botão «Atividade dos agentes» no cabeçalho de Conexões** (o dachshund, ao lado do catálogo
  MCP): abre a auditoria de todas as conexões sem passar pela paleta de comandos.
- **SQL colorido na «Atividade dos agentes»**: a query de cada chamada do agente (na linha e no
  detalhe expandido) tem o mesmo realce do resto do app. Só para engines SQL; Mongo, Redis, Kafka
  e demais seguem em texto puro. O conteúdo do log continua escapado (nada vira HTML).
- **Descrição da conexão para o agente**: campo livre no «Acesso para agentes» (ex.:
  «ERP de produção, base de vendas; para testes use erp-homolog») que o
  `list_connections` entrega ao agente. As tools agora instruem o agente a **perguntar**
  quando mais de uma conexão serve ao pedido, em vez de escolher entre produção e outro
  ambiente por conta própria.
- **Agente rodando, ao vivo**: enquanto um agente executa uma query, o belt.ran mostra
  um painel flutuante com a conexão (selo de produção), o tempo correndo, o SQL e quem
  pediu — e **Cancelar**, que interrompe a query no servidor (o mesmo cancelamento real
  do app). A auditoria registra «cancelada pelo usuário». Se o processo do agente
  morrer no meio, o registro expira sozinho.
- **Produção só por runbook do time**: nova opção por conexão «O agente só roda
  runbooks do time». Com ela, o agente não manda SQL livre (a tool `query` é
  recusada); só executa, pela nova tool `run_doc`, cadernos e consultas da biblioteca
  marcados com a tag **`agent`** — cada bloco na sua conexão (`conn=`), com os
  parâmetros `:nome` como literais escapados (parâmetro faltando é avisado). O
  `list_docs` mostra o que é executável e quais parâmetros pede. Política de escrita
  (aprovação/bloqueio), mascaramento, tempo limite e auditoria continuam valendo.
- **Mascaramento de dados sensíveis para agentes**: por padrão, colunas com nome
  sensível (email, CPF/CNPJ, telefone, senha, token, cartão, salário, nascimento…)
  voltam mascaradas para o agente (`a***@***.com`), inclusive campos aninhados de
  documentos; dá para acrescentar colunas por conexão ou desligar. Uma coluna
  mascarada só pode ser lida como coluna simples do SELECT — com alias, função, cast,
  filtro, junção ou ordenação a consulta é recusada (no Mongo, citar o campo é
  recusado); mensagens do servidor somem da resposta. A grade do app mostra tudo.
- **Aprovação humana das escritas do agente**: nova opção «Escritas do agente» por
  conexão — Permitir, **Pedir aprovação no belt.ran** ou Bloquear (produção oferece só
  Bloquear ou Pedir aprovação; somente-leitura sempre bloqueia). Com aprovação, o
  agente pede, o belt.ran vem para a frente com notificação e mostra quem pede, a
  conexão e o SQL: **Aprovar e executar** ou **Recusar**. Sem resposta em 120 s, expira
  e não roda. As leituras continuam numa sessão somente-leitura no banco; só a escrita
  aprovada roda numa sessão de escrita à parte. A auditoria registra aprovada,
  recusada ou expirou.
- **Conectar agentes em um clique**: no «Acesso para agentes» da conexão, cada
  cliente MCP aparece com o estado (conectado, não conectado, aponta para outro
  belt.ran, não instalado) e um botão: **Claude Code** (pelo CLI `claude mcp add`),
  **Claude Desktop**, **Cursor** e **Codex** (o belt.ran mescla a entrada no arquivo
  de config, preservando o resto, e guarda o original como `.beltran.bak`). O comando
  manual do terminal continua disponível.
- **Edição em linha no ClickHouse**: ligue a edição (✎) num SELECT de uma tabela e
  aplique como nos outros engines. Como o ClickHouse não tem transação nem chave
  única, o «Aplicar» pede confirmação, confere antes que cada linha editada/apagada
  casa com **exatamente uma** linha da tabela (senão não aplica nada) e roda um
  comando por vez: `UPDATE` vira `ALTER TABLE … UPDATE … SETTINGS mutations_sync = 2`
  (o resultado recarregado já mostra o valor novo) e `DELETE` é o lightweight delete.
  Se um comando falhar no meio, diz quantas mudanças ficaram.
- **Cadernos para agentes (opt-in)**: com «Agentes podem ler» ligado na biblioteca,
  o `beltran mcp` ganha `list_docs` (com `filter`) e `read_doc`. O agente lê os
  runbooks e consultas do time direto da pasta, vê em que conexão cada bloco roda e
  executa com `query`. Só leitura, preso à pasta (sem `..`, ocultos ou links para
  fora) e registrado na Atividade dos agentes. A pasta e o opt-in vão para
  `library.json` na pasta de config.
- **Biblioteca em pasta**: consultas e cadernos agora são arquivos numa pasta
  (padrão `~/Documents/belt.ran`, trocável na biblioteca). Caderno = `.md` com
  frontmatter, consulta = `.sql` com cabeçalho `-- belt.ran:`, pasta = subdiretório.
  Versione com Git e compartilhe com o time: os blocos apontam para a conexão pelo
  **nome**, então funcionam na máquina do colega (nome inexistente avisa e não roda).
  A biblioteca antiga migra sozinha na primeira execução, com backup. Favorito,
  parâmetros, histórico de versões e cor de pasta continuam pessoais (fora do arquivo).
  Mudanças feitas por fora (git pull) aparecem ao voltar ao app; salvar por cima de
  uma mudança externa pergunta «Manter a minha / Carregar a do disco»; arquivo em
  conflito do Git abre sem gravar; remover manda para a Lixeira.
- **Auditoria do servidor MCP**: cada `query`/`describe` de um agente vira uma linha
  em `agent-audit.jsonl` (pasta de config do app; rotação em 5 MB) — conexão, SQL,
  desfecho (ok, erro, escrita bloqueada, tempo esgotado, cancelada), linhas, duração e
  o cliente (ex.: `claude-code 2.1.0`). Nova aba **Atividade dos agentes** (paleta de
  comandos ou botão-direito numa conexão com acesso para agentes), com filtros por
  conexão/desfecho, busca e SQL completo por linha.
- **Tempo limite por conexão para o agente** (padrão 60 s, até 1 h, no formulário da
  conexão): ao estourar, a query é **cancelada no servidor** e a sessão segue livre.
  O agente pode pedir um limite menor (`timeout_seconds`), nunca maior.

### Corrigido
- **Segurança dos agentes** (revisão adversarial da aprovação): fora da escrita
  livre vale uma guarda estrita só para agentes (comentário executável do MySQL,
  `set_config`/GUC em literais, `DO`, `dblink`, `pg_terminate_backend`, `KILL`,
  `SET GLOBAL`, `EXEC` em qualquer forma, `BULK INSERT`, `DBCC`, `SYSTEM` do
  ClickHouse; Mongo decidido sobre o comando já parseado; todo `call` de MCP); leitura
  com vários comandos é recusada; no Postgres/MySQL o somente-leitura da sessão é
  reafirmado antes de cada leitura; a sessão refaz se a política/destino mudar no app;
  a sessão da escrita aprovada é descartável; `describe` recusa nome de objeto que é
  comando (fechava uma injeção no Mongo); o diálogo trava os botões quando o pedido
  muda, mostra a contagem de comandos e deixa visíveis caracteres invisíveis/bidi.
- **Edição em linha no grid ("Aplicar") voltou a gravar no SQLite e no SQL Server.**
  A transação era aberta com `START TRANSACTION` (sintaxe só do MySQL), recusada como
  erro de sintaxe pelos dois, e o SQL Server ainda recebia nomes entre crases. Agora
  cada engine recebe a sua sintaxe (`BEGIN` / `BEGIN TRANSACTION` / `START TRANSACTION`)
  e os nomes vêm entre `[colchetes]` no SQL Server, com o delimitador embutido escapado.
- **Formulário de conexão** repaginado: placeholders aparecem apagados (antes pareciam
  valores preenchidos), caixas de texto com a cara dos campos (fonte monoespaçada em
  comando/argumentos/variáveis), sem título «Conexão» vazio no MCP, presets de
  compatíveis só no Postgres/MySQL e o «Acesso para agentes» sem texto partido.
- Ícone do **ClickHouse** voltou a aparecer (o gradiente sumia em traços retos).
- Transação manual (autocommit desligado) no **SQL Server** abre com `BEGIN TRANSACTION`
  (o `BEGIN` sozinho era erro de sintaxe).

### Docs
- README com a manchete voltada a agentes ("Give your AI agents your databases — not
  your passwords"). As promessas de segurança agora seguem o código: o somente-leitura
  é garantido pela sessão do banco no Postgres/MySQL/SQLite/ClickHouse e por guarda de
  comando nos demais; o cancelamento é no servidor onde o protocolo permite.

## [0.24.2] — 2026-10-01

### Alterado
- **macOS: app assinado com Developer ID e notarizado pela Apple** — o `.app` e o
  `.dmg` saem notarizados e com o ticket grampeado: abre com duplo clique, sem o
  aviso de "danificado" nem o `xattr` no Terminal. O CI assina e notariza sozinho.

### Docs
- README sem o workaround de quarentena do Gatekeeper (não é mais necessário).

## [0.24.1] — 2026-09-28

### Corrigido
- **"Copiar tudo (TSV)"** da barra agora copia **todos** os result sets de um script
  multi-statement (antes copiava só o resultado ativo/primeiro). Os botões por-grade,
  no modo empilhado, seguem copiando só o resultado deles.

## [0.24.0] — 2026-09-28

### Adicionado
- **Servidor MCP: tool `describe`** — o agente inspeciona o schema de uma conexão
  (objetos, ou as colunas de uma tabela) sem adivinhar o SQL de metadados por
  dialeto; a introspecção certa por engine fica no servidor.
- **Cancelar execução no Modo diff**: botão Cancelar por lado, cancelamento real no
  servidor (todos os engines).
- **Tabela vazia mostra as colunas** + aviso "sem linhas" (antes o corpo do grid
  ficava em branco).

### Alterado
- README lidera também com o **servidor MCP seguro para agentes de IA** (manchete +
  "Why it exists"); seção do MCP passa a listar as três tools.

### Corrigido
- Explorer: **"Atualizar" detecta objetos novos** — re-busca os nós expandidos (antes
  ficavam abertos e vazios; tabela criada por fora não aparecia).

### Docs
- Workaround do "está danificado" no macOS (quarentena do Gatekeeper) no README, até
  a notarização.

## [0.23.0] — 2026-09-25

### Adicionado
- **belt.ran como servidor MCP para agentes** (`beltran mcp`): Claude Code, Codex e
  outros agentes consultam as conexões salvas via stdio, sem colar credenciais em cada
  sessão — a senha fica no Keychain. Tools `list_connections` e `query`; cancelamento
  do agente vira cancelamento real no servidor. Opt-in por conexão («Acesso para
  agentes»), com o comando `claude mcp add` pronto para copiar no formulário.
- **Engine MCP** de volta ao seletor de conexões.
- **Idiomas**: interface 100% traduzível (catálogo tipado) em **inglês**
  (padrão), **português** e **espanhol** (novo) — erros de query/conexão, monitor,
  cadernos e copiloto no idioma escolhido.
- **Acessibilidade**: todos os modais são diálogos de verdade (nome, foco inicial,
  Tab preso, foco devolvido ao fechar); botões só-ícone nomeados.

### Segurança
- **Somente-leitura garantido pelo banco**: conexões read-only (e o acesso de agentes
  em produção) abrem a sessão em modo leitura no próprio servidor — Postgres, MySQL,
  SQLite e ClickHouse recusam escrita mesmo em SQL que engane a guarda de texto (CTE
  com DELETE, `SELECT … INTO`, `$out/$merge` no Mongo). A guarda de texto também foi
  endurecida (escritas em qualquer ponto da instrução).
- Redis somente-leitura bloqueia comandos de escrita.

### Corrigido
- Overview do monitor no MySQL 8 (mistura de collations).
- Erro de senha no Linux/Windows explica o cofre do SO em vez de «acesso negado».
- Resposta das tools do agente em JSON compacto.

## [0.22.0] — 2026-09-23

### Adicionado
- **Cancelamento real nos 11 engines**: nova capability `canCancel` (a UI só oferece
  Cancelar onde há cancelamento de verdade — fim do botão fake) + implementação por
  driver — Redis (`CLIENT UNBLOCK`/`KILL`), DynamoDB/MCP/Kafka (aborta o request
  in-flight), MongoDB (`killOp` via `$currentOp` pelo comment); relacionais e SQLite
  já cancelavam. Toast **"cancelada em X ms"** com a latência real.
- **Notebooks cross-engine**: **conexão por bloco** persistida (biblioteca + export/
  import `.md` com `conn=` na cerca) e **parâmetros conscientes do engine** (SQL →
  literal `'valor'`; engines de comando → valor cru), com os valores persistidos junto
  do doc. Um runbook consulta Postgres num bloco e Redis/Kafka no seguinte.
- **First-run**: conexão **Demo (local)** (SQLite em memória) + script pronto —
  primeira query em segundos, sem configurar nada.

### Alterado
- README lidera com a tese do **cockpit poliglota** (os 11 engines viram prova, não
  manchete).

### Corrigido
- Cronômetro "executando…" não reseta mais ao trocar de aba e voltar (ancorado no
  início real da query).

## [0.21.0] — 2026-09-19

### Alterado
- **Auto-update via repositório público de distribuição** (`belt.ran-dist`): o CI
  espelha os instaladores + `latest.json` (com URLs reescritas) no repo público,
  para o updater funcionar sem expor o código-fonte (que segue privado). Endpoint
  do updater passa a apontar para o `belt.ran-dist`.

## [0.20.0] — 2026-09-19

### Adicionado
- **Auto-update assinado**: chave de assinatura do updater configurada e workflow
  de release (CI) que publica os instaladores + `latest.json` a cada tag `vX.Y.Z`.

### Alterado
- **Inglês como idioma padrão** da interface (pt-BR segue selecionável nas
  Configurações); README reescrito em inglês.
- **Licença proprietária** ("todos os direitos reservados") + metadados de
  autoria (Rafael Duarte Beltran) em package.json, Cargo.toml e tauri.conf.json.

### Corrigido
- **Detecção de SO** pelo backend (Rust) em vez da heurística do webview — os
  atalhos exibem o modificador certo (⌘ no mac, Ctrl no Windows/Linux).

## [0.19.0] — 2026-09-19

### Adicionado
- **Grids empilhados**: vários result sets aparecem um embaixo do
  outro, com **toggle ▤ empilhado / ▦ abas** (persistente). Exportar/copiar agora
  são **por grid** (botão em cada cabeçalho), e o menu de cada grid mira o certo.
- **Reordenar abas por arraste** nos três modos (horizontal, vertical e rail),
  via eventos de mouse (compatível com o webview do Tauri).
- **Ctrl+Setas** no editor: pula palavra a palavra; com Shift, estende a seleção.
- **Executar pelo teclado conecta a aba** desconectada quando a escolha é óbvia.
- **Painel de metadados** ganha **chaves estrangeiras**, **comentário/descrição**,
  **data de criação** e **contagem exata** de linhas sob demanda; e um botão
  **«Abrir dados»** (que já executa o SELECT).
- **Janela de resultados destacada** recebe os controles (formato, export, toggle);
  eles somem da janela original enquanto destacado.
- **Formato por grid** no modo empilhado: cada resultado com seu próprio seletor
  (tabela/árvore/JSON).
- **Painel de metadados por tipo de objeto**: funções/procedures/triggers/views
  abrem com a seção **«Definição»** (DDL). «Abrir dados» só em objetos consultáveis.
- **Executar script inteiro sem `;`**: separa os statements por início de linha
  (junta com `;`) — multi-statement sem ponto e vírgula não erra mais.
- **Pastas de conexões aninhadas**: agrupe servidores em pastas e **subpastas**
  (menu «Nova subpasta…»); **arraste** uma conexão para uma pasta ou uma **pasta
  inteira para dentro de outra**. Renomear/excluir tratam a subárvore.

### Alterado
- **Copiloto SQL (IA) desligado e escondido** por ora (flag `AI_ENABLED`): some
  o botão, o painel, o atalho e a entrada na paleta. Reverter é trocar a flag.
- **Botões de transação** (Commit/Rollback) com hierarquia visual clara; a barra
  da consulta quebra em linha em vez de cortar os controles.

### Corrigido
- **Autocomplete/busca no MySQL**: catálogo excluía o `information_schema` que
  afogava as tabelas do usuário; o autosuggest fantasma passa a respeitar o engine.
- **Clique no editor** com zoom da interface ≠ 100% (contra-zoom do Monaco), e
  seleção de linha correta ao clicar.
- **Statements sem `;`**: rodar o comando sob o cursor separa por início de linha
  (sem quebrar CTE/UNION/continuações).
- **Comentário `--` colado** (MySQL) deixa de dar erro de sintaxe.
- **Grid**: largura de coluna fixa no scroll; cabeçalho/exportar do empilhado não
  desalinham ao rolar; barra de resultados mais coesa.
- **Conexão**: falha não trava a re-tentativa; erro do Postgres mostra a causa
  real (não só "db error"); **negar o Keychain** não prende mais a senha vazia.
- **Abrir tabela** já executa e mostra os dados; simetria entre os rails.

## [0.18.0] — 2026-09-17

### Adicionado
- **Barra de contexto "você está aqui"** acima do editor: bolinha de status (verde/cinza), conexão em destaque e — em PostgreSQL
  e SQL Server — um seletor **«banco ▾»** que lista os bancos e reconecta a aba ao
  escolhido. Nas demais engines, informativo.
- **Painel de metadados na base do explorer**: clicar numa
  tabela/view mostra as **colunas** (nome, tipo, nullable, PK) sem abrir aba.
- **Seção Propriedades** por objeto: tamanho, nº de linhas, engine/dono etc.,
  conforme o motor — PG (tamanho total/dados/índices, dono, linhas est.),
  MySQL/Doris (engine, linhas, dados, índices, collation), SQL Server (linhas,
  reservado), ClickHouse (engine, linhas, disco), SQLite (linhas).
- **Painel de metadados minimizável** (só o cabeçalho) com estado persistente e
  seções recolhíveis (Propriedades / Colunas).

## [0.17.0] — 2026-09-17

### Corrigido
- **Autocomplete/copiar/find voltaram**: o build "core slim" do Monaco (`editor.api`)
  não incluía o `suggestController` — os provedores registravam, mas não havia widget
  para exibir. Voltamos ao `edcore.main` (contribuições do editor, sem as ~90 linguagens).
- **Selecionar-tudo (⌘A) preso ao box**: fora de um campo editável, o ⌘A nativo varria
  todos os trechos selecionáveis da página (editor + mensagens + erro + histórico). Agora
  seleciona só o box onde o cursor está; Monaco e inputs cuidam do próprio ⌘A.
- **Conectar a aba acende a conexão no explorador**: ao conectar uma aba, a conexão à
  esquerda continuava "off". Agora abre uma sessão de metadados dedicada (sem refetch
  redundante do catálogo) e a marca como ativa.
- **Animação de carregamento visível**: o spinner de execução era um anel cinza de
  10px quase invisível. Ganhou cor (accent) e tamanho, assume o slot do ícone do engine
  enquanto roda, e agora aparece nos três formatos de aba (horizontal, vertical, rail).

### Adicionado
- **Executar pelo teclado conecta a aba**: `F5` / `⌘Enter` / `⇧Enter` numa aba
  desconectada não faziam nada. Agora conectam "na lata" quando a escolha é óbvia (a
  própria conexão da aba ou a única compatível) e rodam; com várias, oferecem um seletor.

## [0.16.0] — 2026-09-17

### Adicionado
- **ESC fecha o modal/overlay de topo** (editar conexão, sessão, backup, etc.).
- **Busca de objetos** no explorer vira um toggle (lupa) — some por padrão, libera espaço.
- **Grid editável** agora dá pra sair: o botão de edição (✎) virou toggle (liga/desliga).

### Alterado
- **Workspace switcher movido para o topo da sidebar** (seletor de largura cheia), fora
  da barra de abas.
- **Lista de conexões neutra por padrão**: a cor (barra/tinta) só aparece quando é sinal —
  cor personalizada da conexão ou ambiente de produção/staging. Fim do "arco-íris" listrado.
- **Tela de Sessão reformatada**: seções Parâmetros/Flags, label à esquerda e controle
  proporcional (dica na linha abaixo), flags em grid de duas colunas.
- **Fonte monoespaçada unificada** em todo o app (define `--mono` no tema).

### Corrigido
- **Tema claro mais legível**: texto secundário com contraste maior (o `solarized-light`
  estava ilegível) e o rótulo de conexão de produção não usa mais um rosa que sumia no branco.

## [0.15.0] — 2026-09-15

### Adicionado
- **Navegação por teclado no Object Explorer**: a árvore de objetos agora é uma
  árvore ARIA — setas ↑↓ movem o foco, →← expandem/colapsam, Enter/Espaço ativam;
  foco visível e roving tabindex.
- **Diferenciação de aba por ambiente e cor da conexão**: abas de **produção**
  saltam em vermelho (staging em laranja) e a cor personalizada da conexão passa a
  refletir na aba — segurança contra rodar query no ambiente errado.
- **Workspaces nomeados**: crie, alterne, renomeie e remova contextos salvos de abas
  pelo switcher à esquerda da barra. Alternar **preserva as sessões** (as abas ficam
  vivas em memória). Migração automática do workspace único existente para "Padrão".

### Corrigido
- **Erros de conexão precisos e cross-engine**: em vez de uma mensagem genérica que
  descartava o texto do servidor, o erro mostra a causa real com a **mensagem crua
  preservada** e um box modal. O caso "host/IP não autorizado" (pg_hba no PostgreSQL,
  `is not allowed to connect` no MySQL) tem mensagem própria — não é mais confundido
  com TLS/SSL. Cobre auth, servidor inacessível, TLS e mais, em todas as engines.

### Alterado
- Barra de abas mais suave: larguras uniformes, cantos arredondados, mais compacta,
  e botão de fechar (×) com alvo de clique maior.
- README reflete os **11 engines** (antes citava só 3); documentação interna sincronizada.
- Interno: parede de modais extraída de `App.tsx` para `<AppModals>` (−148 linhas).

## [0.14.0] — 2026-09-13

### Adicionado

- **Notebooks híbridos:** cada célula do caderno pode rodar na sua própria
  conexão (ou herdar a do caderno), com indicador quando difere e sessão por
  conexão aberta sob demanda. "Rodar tudo" executa cada célula no banco certo.
- **Monitor de Insights + alertas (modo avançado DBA):** amostragem contínua por
  conexão, sparklines de tendência e um feed de alertas (consulta lenta, bloqueio
  ativo, conexões altas) que abre/mantém/resolve sem spam. Atrás de uma
  preferência "Modo avançado (DBA)" nas Configurações.
- **Notificações de sistema** para os alertas — inclusive quando uma **consulta
  longa termina**. Permissão pedida ao abrir o painel; botão de teste.
- **Monitor completo do SQL Server** via DMVs (visão geral, sessões, cadeias de
  bloqueio, tamanho de tabelas e top queries).
- **Funções built-in no autocomplete** por engine (PG/MySQL/SQL Server/SQLite/
  ClickHouse), inseridas como snippet `nome()` com assinatura.
- **Seleção de células por bloco** no grid (arraste) e **⌘⇧C** para copiar a
  seleção com cabeçalho de coluna.
- **Troca de abas por ⌘E** (MRU + busca) e **indicador de conexão** sempre
  visível.
- **Cor-assinatura por engine** para diferenciar conexões à primeira vista.

### Alterado

- **Editor Monaco no core slim** (`editor.api`): sem as linguagens/serviços não
  usados — bundle principal de ~5,3 MB para ~4,1 MB, boot mais rápido.
- **Abas:** nomes genéricos e previsíveis ("Consulta N"), renomeáveis; largura
  que abraça o conteúdo, com ícone do engine.
- **Grid:** largura de coluna fixa e previsível (não adapta mais ao conteúdo);
  visualizador de célula compacto (abraça o conteúdo em vez de janela fixa).
- Seleção de texto restrita ao conteúdo (comportamento nativo de desktop).
- Refatoração interna: registry único por engine consolidando os descritores.

### Corrigido

- **Notebook rodava SQL na conexão errada:** a conexão do caderno agora é
  visível e trocável (era invisível e presa à aba ativa na criação).
- **SQL Server:** mostra os bancos de sistema no explorer; o autocomplete
  conhece o schema `sys` (sem falso "tabela não encontrada").
- **MySQL/Doris:** os schemas agrupam sob o nó "Databases", como PG/SQL Server.

## [0.13.0] — 2026-09-12

### Segurança

- **Correção de XSS nos cadernos:** a URL de um link em bloco de texto (Markdown)
  tem as aspas neutralizadas antes de virar `href`, impedindo que conteúdo de
  caderno injete HTML/handlers de evento na janela.
- **Content Security Policy restritiva** na webview (`script-src 'self'`, sem
  `unsafe-eval`/`unsafe-inline`) — defesa em profundidade contra XSS.
- **Escape de identificadores SQL** ao abrir tabelas/objetos: nomes com aspas,
  crases ou colchetes não quebram mais a query gerada.

### Alterado

- **Editor Monaco empacotado localmente:** o editor deixou de ser baixado de um
  CDN em tempo de execução. O app agora edita **offline** e não depende de rede
  para carregar o editor.

### Acessibilidade

- Cabeçalhos colapsáveis da barra lateral navegáveis por teclado (Enter/Espaço,
  `aria-expanded`).
- `aria-label` em botões só-ícone (abas, barra de resultados, sidebar, copiloto)
  e foco visível no campo de parâmetros dos cadernos.

## [0.12.1] — 2026-08-20

### Adicionado

- **Realce de SQL nos blocos de caderno:** keywords, strings, números,
  comentários e `:params` coloridos (temáticos) enquanto se digita, via uma
  camada de highlight por trás do editor de cada bloco SQL/gráfico.

## [0.12.0] — 2026-08-20

### Adicionado

- **Cadernos (Docs).** O notebook virou um artefato de
  primeira classe: **salvo e versionado** na biblioteca, com **blocos** de texto
  (markdown), **SQL** (resultado inline) e **gráfico** (barras/linha/pizza,
  colunas configuráveis). **Slash `/`** insere/converte bloco; **@menções** a
  tabelas e outros cadernos com autocomplete, **clicáveis**, e painel de
  **referências/backlinks** ("menciona" / "referenciado por"). **Barra de
  parâmetros** (`:nome`) preenchida uma vez → relatório reproduzível. **Histórico
  de versões com diff** lado-a-lado. **Tela cheia** e **painel "Cadernos"**
  próprio na barra lateral. **Docs-como-arquivos**: exporta/importa `.md`
  git-friendly (SQL em ```sql, gráfico em ```chart) — versione com o seu Git.
- **Engine Redis** (10º): driver RESP próprio (TCP/TLS, AUTH/ACL, SELECT);
  `view <key>` type-aware, `keys` via SCAN; explorer de chaves; monitor por INFO.
- **Engine DynamoDB** (11º): serviço AWS com **SigV4** feito à mão; DSL
  `tables`/`describe`/`scan` + **PartiQL** (SELECT/INSERT/UPDATE/DELETE);
  DynamoDB Local via endpoint.
- **Busca global de objetos (⌘P)**: acha tabela/coluna em todas as conexões
  conectadas (inclui bancos derivados) e abre num SELECT.
- **"Script as ▸"** no objeto: CREATE/SELECT/INSERT/UPDATE/DROP com as
  colunas reais e bind vars `:coluna` (submenu no menu de contexto).
- **Perfil de dados de coluna**: distintos/nulos/min-max + top-N com barras.
- **Abas verticais**: coluna redimensionável, **colapsável em
  rail**, **agrupada por conexão** com efeito **alluvial** (espessura ∝ nº de
  abas). Alterna com as horizontais (⇳).

### Mudado

- **Agrupamentos na árvore**: nó **Databases** (PG e SQL Server) e
  pasta **Programabilidade** (Funções/Procedures/Sequências/Tipos/Triggers).
- **MCP**: guarda em tool com efeito colateral (write/create/delete…) — bloqueia
  em só-leitura, confirma em produção; leituras livres.

### Corrigido

- **Abas**: empilhamento horizontal não sobrepõe mais o conteúdo (a barra deixou
  de ser encolhida pelo flex — `flex: none`); ícone de caderno virou SVG (fim do
  emoji "quebrado"/dobrado nas abas); reabrir um Doc pela lista funciona.

## [0.11.1] — 2026-08-20

### Mudado

- **Deletar conexão só pelo botão direito:** removido o **×** de remover que
  ficava nas ações de hover da linha da conexão — apagava por acidente com um
  clique. A remoção agora é só pelo menu de contexto ("Remover conexão").

## [0.11.0] — 2026-08-20

### Adicionado

- **MCP (Model Context Protocol) como novo engine** — trate um **servidor MCP
  como fonte de dados** e **depure-o**. A "conexão" é um servidor MCP falado por
  **JSON-RPC 2.0** sobre **stdio** (o belt.ran sobe o processo: comando + args +
  env) ou **HTTP** (URL + headers). O explorer lista **Tools · Resources ·
  Prompts** do servidor; a "query" é uma DSL de shell:
  `info` · `tools` · `call <tool> {…}` · `resources` · `read <uri>` ·
  `templates` · `prompts` · `prompt <nome> {…}` · `ping`. Duplo clique numa tool
  pré-preenche `call …`; num resource, `read …`. O **inspector** vem de graça: o
  **JSON-RPC cru** (request/response) de cada chamada aparece na aba **Mensagens**
  — depurar o servidor é ver a conversa. O **monitor** vira um mini-inspector
  (Servidor · Tools · Resources). Backend `engine/mcp.rs` (hand-rolled, sem SDK),
  validado contra o servidor de referência `@modelcontextprotocol/server-everything`.
- **Autocomplete da DSL do MCP** — o editor sugere os **verbos**, os **nomes das
  tools** do servidor conectado, as **URIs dos resources**, os nomes dos
  **prompts** e, dentro do `{…}`, as **chaves de argumento** (do inputSchema).
- **Realce de sintaxe do MCP** — linguagem própria no editor (verbos, tool/uri
  alvo, strings, números, chaves e delimitadores coloridos), separada do SQL.
- **Catálogo de servidores MCP** — botão **⬢** (e a paleta de comandos) busca o
  **registro oficial** (registry.modelcontextprotocol.io); escolher um servidor
  pré-preenche uma conexão nova (stdio via `npx`/`uvx`/`docker`, ou HTTP pela URL
  do endpoint), já listando as variáveis de ambiente obrigatórias.

### Mudado

- **Toolbar de resultados colapsada** — as exportações (Copiar/CSV/Excel/JSON/
  INSERTs) viraram um único menu **Exportar ▾**, e as ações (editar, comparar,
  gráfico, nova janela) viraram **ícones com tooltip**. Bem mais limpo e ocupa
  metade do espaço.
- **MCP estilo shell:** digitar o nome de uma tool direto (sem `call`) já a
  invoca; o explorer só mostra as categorias (Tools/Resources/Prompts) que o
  servidor **anuncia nas capabilities**; duplo clique gera o **esqueleto dos
  argumentos** já preenchido; o menu do servidor e o modal de conexão foram
  adaptados ao MCP (sem designer/backup-SQL/ER; sem URL host:porta; validação
  por comando/URL em vez de host/usuário).

## [0.10.0] — 2026-08-19

### Adicionado

- **PostgreSQL: listar e explorar todos os bancos**. Quando a
  conexão **não** define um banco específico, o explorer lista **todos os
  bancos** do cluster; cada banco **expande in-place** mostrando seus schemas →
  categorias → tabelas → colunas/índices, cada um com sua própria sessão
  dedicada (o PG prende uma conexão a um banco). **Duplo clique** ou
  **botão-direito → "Nova consulta neste banco"** abre uma aba mirando aquele
  banco (título `conn ▸ banco`, banco na barra de status). Conexão **com** banco
  fixo segue mostrando os schemas dele. (Limitação: o autocomplete da aba usa o
  catálogo da conexão, não o do banco-alvo — a árvore mostra as tabelas certas.)
- **Erro sublinhado no editor:** quando uma query falha, o token problemático
  (coluna/tabela inexistente ou o "perto de X" da sintaxe) é **marcado no editor
  e revelado**, cross-engine.

### Corrigido

- **Vazamento de conexão:** `connectExplorer` trocava a sessão do explorer sem
  fechar a anterior — reconectar/conectar 2x deixava a conexão PG pendurada.
  Agora fecha a anterior; e desconectar fecha também as sessões derivadas por
  banco (do browsing de bancos).
- **Resultado vazio abre Mensagens, não grid:** consulta sem linhas (SELECT 0,
  INSERT/UPDATE/DELETE, DDL) mostra a aba **Mensagens** com a contagem
  ("N linha(s) retornada(s) — a consulta não trouxe resultados") em vez de um
  grid vazio sem necessidade.
- **Stream ocioso auto-fecha:** um stream abandonado (rolou metade, deixou a aba
  aberta) segurava a transação read-only do PG — agora fecha após ~60s ociosos,
  liberando a conexão.

### Mudado

- **Rede de testes reforçada** (foco em solidez, sem mudar comportamento):
  instalada a Testing Library; **as guardas de escrita passaram a ser testadas**
  na orquestração (somente-leitura bloqueia, produção confirma, DELETE sem WHERE
  confirma, DSL traduz, cancelar aborta — SQL **e** MongoDB); a lógica de decisão
  de abas (`taborder`) e do workspace (`workspace`) saiu dos hooks para módulos
  puros testados. Suíte 255 → 298 testes.

## [0.9.0] — 2026-08-11

### Adicionado

- **Zoom da interface e do editor** (separados): controles **− % +** na barra de
  status. A **interface** dá zoom com **⌘/Ctrl +/−/0** (CSS
  `zoom` no root, nítido) e o **editor de query** tem seu próprio tamanho de
  fonte (**A− / A+**, ou **⌘/Ctrl + scroll** no editor). Ambos persistem entre
  sessões. Módulo puro `zoom.ts` com testes.
- **Mensagens de erro explicadas** ao rodar SQL: em vez de só o texto cru do
  servidor, a aba **Mensagens** agora mostra um **título claro em pt-BR** + uma
  **dica acionável**, mantendo a mensagem original por baixo. Reconhece as
  assinaturas de PostgreSQL, MySQL, SQL Server, SQLite e ClickHouse para: coluna/
  tabela inexistente, erro de sintaxe (com o ponto aproximado), valor duplicado
  (unique), NOT NULL, chave estrangeira, CHECK, coluna ambígua, tipo/conversão,
  divisão por zero e permissão. Além disso, o driver PostgreSQL passa a
  **repassar o DETAIL e o HINT** do servidor (ex.: *"talvez você quis a coluna
  pg_tables.schemaname"*) — que antes eram descartados. E um **"você quis
  dizer?"** próprio (distância de edição contra o catálogo da conexão) sugere a
  coluna/tabela mais próxima em **qualquer engine** — não só no PostgreSQL.
  Módulo puro `queryError.ts` com testes.
- **DSL de dados uniforme entre engines** (a mesma gramática, engines
  diferentes) — atalho estilo shell que compila para a query nativa:
  `find <tabela> [where <cond> [and …]] [order by <col> [asc|desc]] [limit N]` e
  `count <tabela> [where …]`. Vira **SQL** nos relacionais (com `TOP` no SQL
  Server em vez de `LIMIT`) e **`db.coll.find()/countDocuments()`** no MongoDB.
  Conveniências de shell: bareword vira string (`status = pago`), número/
  `true`/`false`/`null` reconhecidos, `like x` casa substring (`%x%`/`$regex`),
  `in (a, b)` vira lista. É **opt-in** — só dispara quando a 1ª palavra é
  `find`/`count`; qualquer SQL/mongosh/Kafka normal passa intacto. Módulo puro
  `dsl.ts` com testes; injetado no caminho de execução antes das guardas.

### Corrigido

- **Janela "zuada" ao trocar de monitor** com DPI/resolução diferente: o
  WKWebView podia ficar borrado ou mal dimensionado até um repaint. Agora, a
  cada mudança de escala (`onScaleChanged`), o app força **relayout do editor**
  e um **nudge de 1px** na janela (re-rasteriza), reaplicando o zoom.

## [0.8.0] — 2026-08-09

### Adicionado

- **Nível de isolamento por conexão** (PostgreSQL, MySQL, SQL Server): no modal
  de conexão dá pra escolher o padrão de isolamento — *READ UNCOMMITTED / READ
  COMMITTED / REPEATABLE READ / SERIALIZABLE* (e **SNAPSHOT** no SQL Server) —
  que o driver **aplica a cada conexão** (inclusive reconexão), no dialeto de
  cada banco (`SET SESSION CHARACTERISTICS…` no PG, `SET SESSION TRANSACTION…`
  no MySQL, `SET TRANSACTION ISOLATION LEVEL…` no SQL Server). Complementa o
  painel ⚙ Sessão (que ajusta ao vivo). Módulo `isolation.rs` com testes.
- **Autosuggest estilo shell** (fish/zsh-autosuggestions): ao digitar, o editor
  sugere o **resto da consulta** como texto fantasma cinza, a partir do
  **histórico** (a entrada mais recente que casa com o que você já escreveu) —
  ótimo para consultas grandes ou repetitivas, inclusive os comandos da **DSL do
  Kafka/Mongo**. **Tab** aceita; só aparece com o cursor no fim (como no shell).
  **Senhas ofuscadas:** em comandos de criação de login/usuário
  (`PASSWORD '…'`, `IDENTIFIED BY '…'`, `WITH PASSWORD = '…'`, `pwd: "…"`) a
  senha vira `'••••••'` no fantasma e ao aceitar — nunca reexibe nem reinsere o
  segredo, e não sugere dentro de uma string aberta. Módulo puro
  `autosuggest.ts` com testes.
- **Apache Kafka** como novo engine (8º) — o primeiro de **streaming de
  eventos**. **v1: ler.** Conectar a um cluster (bootstrap brokers em
  host:porta, ou lista separada por vírgula; SASL PLAIN via usuário/senha),
  listar **tópicos** (com nº de partições) no explorer, e **consumir mensagens**
  no grid: cada mensagem vira uma linha (`partition · offset · timestamp · key ·
  value · headers`), key/value em texto (UTF-8) ou base64 quando binário. Abrir
  um tópico gera `consume <topico> from latest limit 200`; também dá pra escrever
  `topics` ou `consume <t> from earliest|latest [limit N] [offset N]`. Backend
  **rskafka** (puro Rust — mantém a build portável). Ícone próprio (nós
  conectados). Validado contra um Redpanda real.
  - **Schema Registry:** informe a URL do registry na conexão e o `consume`
    **decodifica** as mensagens do wire format (magic byte + schema id) para
    **JSON legível** — **Avro** (via `apache-avro`) e **JSON Schema**; aparece a
    coluna `schema` com o id. O comando `schemas` lista os subjects. (Protobuf
    fica para depois.)
    - **Autenticação no registry (Basic auth):** campos *usuário/senha* do
      Schema Registry na conexão — o driver envia `Authorization: Basic` em
      toda chamada (resolver schema e `schemas`). Cobre o **Confluent Cloud**
      (API key:secret) e registries self-hosted protegidos. Sem credenciais,
      nenhum cabeçalho é enviado; com credenciais recusadas o erro é claro
      (*"autenticação recusada"*) em vez de falha de parse.

  - **Produzir** mensagens: `produce <topico> [key <k>] value <mensagem>` publica
    no tópico (com guarda — bloqueia em somente-leitura, confirma em produção).
  - **Consumer groups e lag:** `groups` lista os grupos (tópicos/partições) e
    `lag <grupo>` mostra committed/log_end/**lag** por partição — decodificando o
    tópico interno `__consumer_offsets` (o rskafka não tem API de grupos).
  - **ACLs ao vivo:** como o rskafka não expõe o admin protocol, o belt.ran fala
    **`DescribeAcls`/`CreateAcls`/`DeleteAcls` na mão** (TCP próprio, versões
    não-flexíveis v1) — com **SASL PLAIN** (SaslHandshake/Authenticate) quando o
    cluster exige auth. A DSL ganha `acls` (lista todas), `grant <principal> <op>
    on <topic|group|cluster|txid> <nome> [allow|deny] [host <h>] [pattern
    literal|prefixed]` e `revoke …`. No explorer, o Kafka passa a ter um nó
    **ACLs** (no lugar de "Segurança") que lista as ACLs reais do cluster;
    botão-direito → *Nova ACL (grant)…* / *Revogar…* (abrem o comando exato numa
    aba para revisar e executar). Timeouts nas leituras evitam travar num
    descasamento. Validado contra Redpanda com authz+SASL (round-trip
    grant→acls→revoke). SASL_SSL (TLS) e SCRAM no admin ficam para a próxima.
  - **Monitor de brokers:** o Kafka ganha um monitor de atividade real (não mais
    o stub). Fala `Metadata` no mesmo admin protocol cru (brokers, réplicas,
    ISR) e projeta em três painéis: **Visão geral** (KPIs — brokers, controller,
    tópicos, partições, **sub-replicadas**, consumer groups, **lag total**),
    **Brokers** (id/host/porta/rack, controller marcado) e **Grupos & lag**
    (lag total por grupo, com status atrasado/em dia). A DSL ganha `cluster`,
    `brokers` e `lag` **sem argumento** (resumo de todos os grupos; `lag <grupo>`
    segue detalhando um). O `MonitorView` virou consciente da engine (painéis,
    rótulos e ações de matar/cancelar configuráveis por driver). Validado contra
    Redpanda real.
  - **Kafka de nuvem — TLS/SASL_SSL + SCRAM:** conectar em Confluent Cloud, MSK,
    Aiven & cia. O driver (rskafka) passa a fazer **TLS** (feature transport-tls,
    reusando o mesmo rustls do resto do app — `require` aceita autoassinado,
    `verifyfull` valida a CA do sistema). O admin protocol cru (ACLs + metadata)
    também fala **por cima do TLS** e ganhou **SCRAM-SHA-256/512** implementado
    na mão (PBKDF2 + HMAC + client proof do RFC 5802), além do PLAIN. O campo
    **Segurança** ganha `SASL_SSL`, que **liga TLS automaticamente** (nunca
    conecta em claro por engano). Validado ponta a ponta contra um Redpanda com
    TLS + SASL/SCRAM (produzir/consumir e `acls`/`brokers` sobre a mesma conexão
    cifrada).

  Fora da v1: Protobuf no registry.
- **Tela de conexão repaginada**: botões de servidor com o
  **ícone de cada engine**, layout em **seções** (Servidor · Identificação ·
  Conexão · Avançado) e mais largo; **campo de URL de conexão** que
  **cola-e-preenche** os campos (`postgresql://…`, `mongodb://…`, `jdbc:…`,
  caminho `.db` → SQLite) e um botão **Copiar** (sem a senha); **cor da conexão**
  escolhida no próprio modal; e **teste com detalhe** — latência e versão do
  servidor, não só "ok". Módulos puros `connstring.ts` (parse/gera a URL) com
  testes; o `test_connection` do backend passa a devolver versão + tempo.
- **Campos de conexão por engine:** o formulário mostra os atributos que fazem
  sentido pra cada banco. **Kafka** vira "Bootstrap servers" (lista de brokers),
  sem "banco de dados", com **Segurança** (PLAINTEXT/SASL_PLAINTEXT) e
  **mecanismo SASL** (PLAIN/SCRAM-SHA-256/SCRAM-SHA-512); **MongoDB** ganha
  **authSource**. Suportado por um saco de atributos por driver (`options`) no
  perfil, honrado no backend (SASL do Kafka, authSource do Mongo).
- **MongoDB** como novo engine (7º) — o primeiro NoSQL/documento. **v1:
  leitura + exploração.** Conectar, explorar (bases → coleções → índices, campos
  inferidos por amostragem), e consultar com **duas formas**: comando de shell
  (`db.colecao.find({…})` / `aggregate([…])` / `show collections`) **ou** um
  filtro `{…}` / pipeline `[…]` JSON puro sobre a coleção ativa. Filtros aceitam
  sintaxe mongosh (chaves sem aspas, aspas simples, `$op`). Os documentos são
  **projetados numa tabela** (cada doc = 1 linha, colunas = união dos campos de
  topo com `_id` primeiro, aninhados → JSON na célula, ObjectId → hex) — então o
  grid, as views Árvore/Texto e export reaproveitam tudo. Ícone próprio (folha
  neon). Validado contra um MongoDB 7 real.
  - **Autocomplete próprio:** coleções após `db.`, métodos após `db.coll.`,
    campos da coleção (inferidos por amostragem) + operadores (`$gt`, `$match`…)
    dentro dos argumentos.
  - **Streaming (scroll infinito)** em `find`/`aggregate`: cursor paginado com
    backpressure; as colunas são fixadas na 1ª página (campos que só aparecem em
    documentos posteriores ficam de fora da tabela).
  - **Escrita** com guardas: `insertOne/Many`, `updateOne/Many`, `replaceOne`,
    `deleteOne/Many`. Bloqueada em conexão somente-leitura; confirma em produção,
    em lote (`…Many`) ou sem filtro; e **raio de impacto** — conta os documentos
    do filtro (`countDocuments`) antes de `update/delete`, avisando "a COLEÇÃO
    INTEIRA" quando o filtro é `{}`.
  - **Editar documento no grid:** ao abrir uma coleção, editar uma célula gera
    `updateOne({ _id }, { $set })`, apagar linha gera `deleteOne`, linha nova
    gera `insertOne`. O `_id` ObjectId vira `{ $oid }` (o parser resolve o EJSON
    `$oid`/`$date`) e o tipo BSON da coluna preserva número/booleano/etc.
  - **Monitor:** visão geral (`serverStatus` — versão, uptime, conexões,
    opcounters, memória, rede), sessões (`currentOp`, com **matar operação** via
    `killOp`) e tabelas (`collStats` — docs/tamanho/índices por coleção).
    Bloqueios/Top não se aplicam ao Mongo (nota no lugar).
- **Apache Doris** como novo engine (6º). Como o Doris fala o protocolo MySQL
  (FE na 9030), reusa o driver MySQL na conexão/execute/streaming/cancel; só
  catálogo, dialeto e painel de sessão são próprios. Funciona: conectar,
  rodar query, grid, explorer (bancos/tabelas/views/colunas), autocomplete,
  streaming (scroll infinito), cancelar, **plano de execução** (`EXPLAIN` em
  texto — o Doris não aceita `FORMAT=JSON`), **definição** (`SHOW CREATE`),
  monitor (visão geral + tabelas) e **painel Sessão** (`query_timeout`,
  `exec_mem_limit`, `parallel_pipeline_task_num`, `enable_profile`, `time_zone`,
  `sql_mode`…). Ícone próprio (pássaro neon). Tudo validado contra um Doris
  real (2.1). FK/índice/usuários ficam de fora (Doris é OLAP; sem esses
  conceitos OLTP); gestão de sessões no monitor e criar tabela pela UI (precisa
  de `DISTRIBUTED BY`) virão depois.
- **Painel "Sessão" ao vivo** (⚙ Sessão na barra da query) com as opções
  próprias de **cada um dos 5 engines**. Lê os valores atuais da conexão e
  aplica na hora (efêmero, sem alterar o perfil salvo):
  - **PostgreSQL:** nível de isolamento, `statement_timeout`, `lock_timeout`,
    `idle_in_transaction_session_timeout`, transação read-only, `search_path`,
    `application_name`, `timezone`.
  - **SQL Server:** nível de isolamento (inclui SNAPSHOT), `LOCK_TIMEOUT` e os
    flags de `SET` (NOCOUNT, XACT_ABORT, ARITHABORT, QUOTED_IDENTIFIER,
    ANSI_NULLS, IMPLICIT_TRANSACTIONS) decodificados de `@@OPTIONS`.
  - **MySQL:** nível de isolamento, `max_execution_time`, `autocommit`,
    `foreign_key_checks`, `unique_checks`, `group_concat_max_len`, `time_zone`,
    `sql_mode`.
  - **SQLite:** `foreign_keys`, `journal_mode` (WAL…), `synchronous`,
    `temp_store`, `busy_timeout`, `cache_size` (via funções `pragma_*`).
  - **ClickHouse:** `max_threads`, `max_memory_usage`, `max_execution_time`,
    `max_result_rows`, `max_block_size`, `join_use_nulls`.

  Módulo puro (`sessionopts.ts`) com testes; só emite os `SET` do que mudou.

### Corrigido

- **"Remover conexão" legível:** o item casava `button.danger` (fundo vermelho
  preenchido) *e* `.menu-item.danger` (texto vermelho), resultando em
  vermelho-sobre-vermelho ilegível. Agora o estado normal é texto vermelho sobre
  o fundo do menu; só no hover enche de vermelho com texto branco.

### Mudado

- **Menu de contexto por engine** no explorer — as ações agora fazem sentido
  para cada tipo de conexão, em vez de um menu de tabela genérico:
  - **Kafka (tópico):** *Consumir (recentes)* e *Consumir do início* (geram
    `consume … from latest|earliest limit 200`) + *Copiar nome do tópico*.
    Some o `SELECT TOP 1000` / *Contar linhas* / *Alterar tabela (designer)* /
    *Gerar dados* / *Comparar dados*, que não existem em Kafka.
  - **MongoDB (coleção):** *Ver documentos (find)*, *Contar documentos*
    (`countDocuments`), *Índices* (`getIndexes`) + copiar nome.
  - **Namespace:** o "cluster" do Kafka e o banco do Mongo não oferecem mais
    *Nova tabela (designer)* / *Backup lógico SQL* / *Diagrama ER* (só *Nova
    consulta* + *Atualizar*).
  - **Conexão (raiz):** *Abrir arquivo SQL…* vira *Abrir arquivo…* nas engines
    não-SQL (Kafka/Mongo); e o **Kafka não mostra mais "Monitor de atividade"**
    — ele só tinha um stub (todos os painéis rodavam `topics`); o monitoramento
    de fato é a própria DSL (`topics`/`groups`/`lag`).
- **"Novo usuário" no dialeto certo de cada engine** (antes era sempre o
  template MySQL): PostgreSQL (`CREATE ROLE`), MySQL (`CREATE USER … FLUSH`),
  **SQL Server** (`CREATE LOGIN` + `CREATE USER FOR LOGIN` + roles
  `db_datareader/writer`), **ClickHouse** (`IDENTIFIED WITH sha256_password`),
  **Doris** (privilégios `*_PRIV` no catálogo `internal`), **MongoDB**
  (`db.createUser` com `roles`, em mongosh) e **Kafka** — que não tem usuário
  SQL: gera um guia comentado de **principals SASL/mTLS + ACLs** via CLI do
  broker (`rpk` / `kafka-acls` / `kafka-configs`). Módulo puro
  `usertemplates.ts` com testes.
- **MySQL/Doris sempre por TCP** (`prefer_socket=false`): antes o driver
  consultava `@@socket` ao conectar em 127.0.0.1 para tentar reconectar via
  unix socket — o que quebrava o Doris (não tem essa variável) e, com túnel
  SSH, apontaria para o socket errado.
- **ClickHouse com sessão HTTP persistente** (`session_id`): agora `SET` (e
  tabelas temporárias) valem entre comandos da mesma conexão — antes cada
  request era uma sessão nova e o ajuste se perdia. É o que faz o painel
  "Sessão" funcionar no ClickHouse.
- **Raio de impacto** nas escritas: antes de confirmar um UPDATE/DELETE/TRUNCATE
  (em produção ou sem WHERE), o belt.ran roda uma sonda `count(*)` do mesmo alvo
  e mostra **quantas linhas serão afetadas de verdade** — em vez de só avisar
  "sem WHERE = todas". Escreve "a TABELA INTEIRA" quando não há escopo. Módulo
  puro (`blastradius.ts`) com testes; sem round-trip extra nas escritas
  escopadas fora de produção.

## [0.7.0] — 2026-08-05

### Adicionado

- **Tema "belt.ran" (fusão)** como padrão — paleta profunda azulada, cantos
  macios, tema Monaco próprio (keyword roxo, JOIN rosa, string âmbar). E **tema
  Claro repaginado** (branco, azul, keywords navy).
- **Rodapé de resultado em abas:** Resultados · Plano · Estatísticas · Mensagens.
- **Performance-first no plano:** faixa de cards de estimativa (custo/linhas/
  tempo) + custo % por nó; e, no modo real (ANALYZE + BUFFERS), estatísticas de
  leituras (cache/disco) e spill em disco. Só números reais do engine.
- **Modos de visão da grade:** Tabela · Árvore · Texto · Transpor.
- **Mascote por engine** na conexão (SVGs neon: elefante PostgreSQL, golfinho
  MySQL, pena SQLite), esmaecido quando desconectado.
- **Cor por conexão** (menu de contexto) — pinta a linha no explorer e o chip do
  rail; ideal para marcar produção e não rodar no banco errado.
- **Barra lateral colapsável** num rail fino (atalho ⌘B).

### Mudado

- **IntelliSense de colunas reescrito:** colunas sempre sugeridas (as do
  FROM/JOIN no topo + rede de segurança com as demais), com o **tipo** no
  «detail» e no hover. Módulo puro (`sqlcomplete.ts`) com testes. JOIN por FK
  não duplica mais e prefere o alias.
- Botões da barra de resultados padronizados; abas de result-set rolam na
  horizontal.
- Coluna de numeração (#) do grid não estica mais.

### Removido

- Painel Arquivos, painel ⚡ Diagnóstico, modos Dev/DBA e o botão Script (o
  script inteiro segue no ⇧⌘Enter e na paleta ⌘K).

## [0.6.4] — 2026-08-02

### Adicionado

- **Autocomplete de colunas** em SELECT/WHERE/ON: sugere as colunas das tabelas
  do FROM/JOIN, não só depois de «alias.».
- **Executar numa aba desconectada pergunta a conexão** (menu) e roda ao
  conectar — substitui o modal de reconexão no boot.

### Mudado

- Abas de query **empilham para baixo** ao lotar a largura, em vez
  de rolar para a direita.
- Cor das keywords de JOIN ajustada para #d74581.

## [0.6.3] — 2026-07-30

### Mudado

- Mascote de espera aparece mais rápido (350ms em vez de 1.5s) — feedback mais
  ágil, sem piscar em query relâmpago.

## [0.6.2] — 2026-07-30

### Corrigido

- **Cancelar não funcionava em SELECT único lento** (ex.: `pg_sleep`). A query
  roda na conexão dedicada do streaming, mas o `stream_id` só chegava ao
  frontend depois da 1ª página, então o Cancelar não a alcançava. Agora o
  streaming devolve o `stream_id` na hora (busca a 1ª página em separado), então
  dá para cancelar já na primeira página.

## [0.6.1] — 2026-07-30

### Adicionado

- **Mascote de espera:** um cachorro salsicha correndo aparece quando a query
  passa de ~1.5s (com contador de segundos). Silhueta vetorizada como um único
  path SVG (~4KB, sem GIF), animada em CSS e colorida pelo tema; respeita
  `prefers-reduced-motion`.

### Interno

- CI: senha da chave de assinatura do update passada como string vazia no
  workflow (a chave não tem senha e o GitHub não permite secret vazio).

## [0.6.0] — 2026-07-30

### Adicionado

- **Auto-update.** O app checa novas versões no boot e mostra um aviso «Nova
  versão → Baixar e instalar» com progresso; ao concluir, reinstala e relança
  sozinho — acabou a reinstalação manual. Artefatos assinados (chave de update)
  e feed no GitHub Releases (`latest.json`).
- **Janela de reconexão ao reabrir.** Com abas da sessão anterior, um modal
  pergunta em qual conexão reconectar (por conexão ou «todas»); nada reconecta
  sozinho.
- **Cor própria para as keywords de JOIN** no editor (verde vibrante), separada
  das demais keywords, nos três temas.

### Corrigido

- **Reconexão ao cair a conexão.** O backend re-tenta uma vez quando a sessão
  morre no meio do execute; erros de conexão devolvem a aba ao estado
  desconectado (com «⏻ conectar» e seletor de conexão) em vez de travar.

## [0.5.1] — 2026-07-30

### Adicionado

- **Seletor de conexão na aba desconectada.** Botão «▾» na barra de status abre
  um menu com todas as conexões (a atual marcada) — dá para religar a aba a
  qualquer conexão, o que também conserta o caso do perfil original apagado que
  antes falhava em silêncio.
- **Seleção múltipla no grid.** Shift+clique/Shift+setas = faixa retangular;
  ⌘/Ctrl+clique = conjunto aditivo; ⌘/Ctrl+C e «Copiar seleção (TSV)» copiam
  tudo respeitando ordenação/filtro visíveis.
- Fonte da UI trocada para **Miriam Libre** (empacotada, offline).

### Mudado

- **Executar roda o statement sob o cursor**: F5 / ⌘Enter / botão
  «Executar» executam o comando onde está o cursor (ou a seleção). O script
  inteiro virou ação separada: **⌘⇧Enter**, botão «Script» e ação na paleta.

## [0.5.0] — 2026-07-26

### Adicionado

- **Tipo das colunas no Postgres + alinhamento numérico no grid.** O PG usava o
  protocolo texto e descartava o tipo das colunas; agora o streaming prepara a
  query para obtê-lo (sem executá-la). Colunas numéricas passam a ser alinhadas à
  direita (tabular-nums) e o tipo aparece no cabeçalho — para PG e MySQL. (Fase 1
  dos "valores tipados"; a decodificação binária dos valores fica para a fase 2.)
- **Erros de conexão amigáveis.** Conexão recusada, autenticação, banco
  inexistente, DNS, timeout e TLS/pg_hba viram mensagens acionáveis em pt-BR (no
  "Testar conexão" e nas falhas de aba), com o erro técnico como detalhe.

### Corrigido

- **Restauração do workspace sem corrida no boot.** O restore virou síncrono
  (inicializadores de estado) em vez de um efeito que corria com a persistência —
  o que, em dev, chegava a apagar as abas salvas. As abas seguem restaurando
  desconectadas.

### Interno

- Cobertura de testes nos módulos puros de risco (sqlcursor, sqlsplit, explain,
  dberror) — 82 testes de front + 17 de engine (Postgres/MySQL reais).

## [0.4.3] — 2026-07-25

### Segurança / Corrigido

- **Continuação do fix da v0.4.2:** a restauração do workspace no boot ainda
  reconectava as abas salvas automaticamente (caminho separado do `newTab`), o
  que reabria a conexão sozinho ao iniciar o app. Agora as abas restauram com o
  SQL preservado mas **desconectadas** — a primeira conexão continua sendo sempre
  um gesto explícito. (Como efeito colateral, uma aba conectada por esse caminho
  fazia o `newTab` liberar as demais; com a reconexão removida, nada conecta no
  boot.)

## [0.4.2] — 2026-07-25

### Segurança / Corrigido

- **Abrir uma aba de consulta não conecta mais ao banco automaticamente.** Antes,
  abrir uma nova aba (inclusive via paleta, que caía no primeiro banco salvo)
  abria uma sessão viva usando a credencial do Keychain — sem nenhum gesto de
  "conectar". Agora a **primeira conexão a cada banco é sempre explícita**: a aba
  só sobe conectada se o banco já foi conectado nesta sessão (pelo explorer ou
  por outra aba); caso contrário abre **desconectada**, com Executar desabilitado
  e um botão «⏻ conectar» na barra de status. Fecha o risco de rodar algo em
  produção numa conexão que nunca foi aberta de propósito.

## [0.4.1] — 2026-07-25

### Corrigido

- **Command Palette (`⌘K`) não abria com o editor SQL focado no macOS.** O Monaco
  usa `⌘K` como prefixo de _chord_ (`⌘K ⌘C`, etc.) e engolia o evento antes do
  atalho global. Agora `⌘K` é registrado como comando direto do editor e o
  listener global roda na fase de captura com `stopPropagation` — o atalho
  funciona independentemente de onde está o foco.

## [0.4.0] — 2026-07-25

### Adicionado

- **Command Palette** (`⌘K`): busca fuzzy ranqueada com realce dos
  caracteres casados, comandos agrupados por categoria, lista de recentes (MRU)
  e navegação por teclado. A paleta também encontra as consultas salvas e as
  abre em nova aba.
- **Biblioteca de consultas**: modal com pastas aninháveis, tags,
  favoritas e busca. Cada consulta guarda descrição, driver, versões e data de
  atualização.
  - Edição de tags direto no card (adicionar/remover inline).
  - Navegação por teclado (`↑↓`/`Enter`).
  - Ordenação **Recentes / Nome A–Z / Manual**; no modo Manual dá para arrastar
    os cards para reordenar (ordem persistida).
  - Arrastar consulta para uma pasta no rail.

### Mudado

- O nome de exibição do aplicativo passou a ser **belt.ran** (com o ponto) na
  janela, no dock/menu e no título — antes aparecia "Beltran".
- `App.tsx` decomposto: fluxo de execução, conexões, persistência, atalhos,
  diálogos, grids destacados e ciclo de vida de abas/grupos viraram hooks; barra
  de abas, toolbars e painéis da sidebar viraram componentes.

## [0.3.0] — 2026-07-25

- Navegação servidor→banco, modo produção/somente-leitura, gráficos, SQLite
  completo, comparação de schemas, i18n PT/EN e rebranding para belt.ran.

[0.7.0]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.7.0
[0.6.4]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.6.4
[0.6.3]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.6.3
[0.6.2]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.6.2
[0.6.1]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.6.1
[0.6.0]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.6.0
[0.5.1]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.5.1
[0.5.0]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.5.0
[0.4.3]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.4.3
[0.4.2]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.4.2
[0.4.1]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.4.1
[0.4.0]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.4.0
[0.3.0]: https://github.com/RafaelD-B/belt.ran/releases/tag/v0.3.0
