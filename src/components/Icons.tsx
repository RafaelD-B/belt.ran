import type { CategoryKey, ObjectLook } from "../catalog";

/** Ícones SVG consistentes, coloridos por tipo de objeto. */

// Cores dos ícones de objeto: tokens por tema (--obj-* em App.css). Os tons pastel do escuro somem no
// branco (a chave amarela era invisível no tema claro), então cada tema tem a sua paleta.
const C = {
  table: "var(--obj-table)",
  view: "var(--obj-view)",
  matview: "var(--obj-matview)",
  foreign: "var(--obj-foreign)",
  func: "var(--obj-func)",
  proc: "var(--obj-proc)",
  seq: "var(--obj-neutral)",
  type: "var(--obj-type)",
  trigger: "var(--obj-key)",
  event: "var(--obj-event)",
  column: "var(--obj-neutral)",
  key: "var(--obj-key)",
  index: "var(--obj-table)",
  user: "var(--obj-proc)",
  folder: "var(--obj-folder)",
  schema: "var(--obj-type)",
  shield: "var(--obj-view)",
};

/** Ícone de objeto 14px. `color` vira o `currentColor` dos traços (var() não vale em atributo SVG). */
function Svg({ children, title, color }: { children: React.ReactNode; title?: string; color?: string }) {
  return (
    <svg
      className="obj-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      style={color ? { color } : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {children}
    </svg>
  );
}

const S = { stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Selo com letra (função, procedure, tipo, sequência) — mesmo desenho para todos. */
function Badge({ color, letter }: { color: string; letter: string }) {
  return (
    <Svg color={color}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill="currentColor" fillOpacity="0.16" {...S} />
      <text
        x="8"
        y="11.4"
        textAnchor="middle"
        fontSize={letter.length > 1 ? 7.5 : 9.5}
        fontWeight="700"
        fontFamily="-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif"
        fill="currentColor"
      >
        {letter}
      </text>
    </Svg>
  );
}

export function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <Svg color={C.folder}>
      {open ? (
        <>
          <path d="M1.8 12.5V4.3a1 1 0 0 1 1-1h3.1l1.4 1.5h5.4a1 1 0 0 1 1 1v1.4" {...S} />
          <path d="M1.8 12.5 3.6 7.6a1 1 0 0 1 .94-.66h9.3a.6.6 0 0 1 .56.8l-1.7 4.76a.6.6 0 0 1-.56.4H1.8z" fill="currentColor" fillOpacity="0.22" {...S} />
        </>
      ) : (
        <path d="M1.8 4.3a1 1 0 0 1 1-1h3.1l1.4 1.5h5.9a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" fill="currentColor" fillOpacity="0.22" {...S} />
      )}
    </Svg>
  );
}

export function SchemaIcon() {
  return (
    <Svg color={C.schema}>
      <ellipse cx="8" cy="4" rx="5.3" ry="2.1" fill="currentColor" fillOpacity="0.25" {...S} />
      <path d="M2.7 4v8c0 1.15 2.4 2.1 5.3 2.1s5.3-.95 5.3-2.1V4" {...S} />
      <path d="M2.7 8c0 1.15 2.4 2.1 5.3 2.1s5.3-.95 5.3-2.1" {...S} />
    </Svg>
  );
}

export function ServerIcon({ on }: { on: boolean }) {
  return (
    <Svg color={on ? C.view : C.seq}>
      <rect x="2" y="2.5" width="12" height="5" rx="1.4" {...S} />
      <rect x="2" y="8.5" width="12" height="5" rx="1.4" {...S} />
      <circle cx="4.7" cy="5" r="0.9" fill="currentColor" />
      <circle cx="4.7" cy="11" r="0.9" fill="currentColor" />
    </Svg>
  );
}

/** Coluna: tabela com a coluna do meio destacada. */
export function ColumnIcon() {
  return (
    <Svg color={C.column}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.6" {...S} strokeOpacity="0.55" />
      <rect x="6.2" y="2.5" width="3.6" height="11" fill="currentColor" />
    </Svg>
  );
}

export function KeyIcon() {
  return (
    <Svg color={C.key}>
      <circle cx="5.3" cy="10.7" r="2.8" fill="currentColor" fillOpacity="0.2" {...S} strokeWidth={1.5} />
      <path d="M7.3 8.7 13.3 2.7 M11.2 4.8l1.7 1.7 M9.6 6.4l1.2 1.2" {...S} strokeWidth={1.5} />
    </Svg>
  );
}

/** Índice: linhas ordenadas + seta (busca rápida), não um gráfico. */
export function IndexIcon() {
  return (
    <Svg color={C.index}>
      <path d="M2.5 4h6 M2.5 8h4.5 M2.5 12h3" {...S} />
      <path d="M12 3v10 M9.8 10.8 12 13l2.2-2.2" {...S} />
    </Svg>
  );
}

export function UserIcon() {
  return (
    <Svg color={C.user}>
      <circle cx="8" cy="5.4" r="2.6" fill="currentColor" fillOpacity="0.2" {...S} />
      <path d="M2.8 13.5c.7-2.6 2.8-4 5.2-4s4.5 1.4 5.2 4" {...S} />
    </Svg>
  );
}

export function ShieldIcon() {
  return (
    <Svg color={C.shield}>
      <path d="M8 1.8 13 3.6v4.2c0 3.1-2 5.3-5 6.4-3-1.1-5-3.3-5-6.4V3.6z" fill="currentColor" fillOpacity="0.16" {...S} />
      <path d="M5.6 7.8 7.4 9.6l3-3.4" {...S} />
    </Svg>
  );
}

/* ---- Mascote por engine (SVGs vêm do registry `engines.ts`) ---- */
import type { DriverKind } from "../types";
import { ENGINES } from "../engines";

export function EngineIcon({ driver }: { driver: DriverKind }) {
  // As duas variantes vão no DOM e o CSS mostra a do tema (trocar de tema não re-renderiza a árvore).
  const e = ENGINES[driver];
  return (
    <>
      <img className="engine-img engine-img-dark" src={e.iconSrc} width={16} height={16} alt="" aria-hidden />
      <img className="engine-img engine-img-light" src={e.iconSrcLight} width={16} height={16} alt="" aria-hidden />
    </>
  );
}

/* ---- Ícones de AÇÃO/UI (herdam a cor do texto via currentColor) ---- *
 * Estilo coeso: traço 1.6, cantos arredondados, viewBox 16. Substituem os
 * emojis genéricos por um conjunto próprio do Beltran.                     */
function ActionSvg({
  children,
  size = 15,
}: {
  children: React.ReactNode;
  size?: number;
}) {
  return (
    <svg
      className="act-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** Executar — play "cheio" com leve energia (bico do beltran). */
export function RunIcon() {
  return (
    <ActionSvg>
      <path d="M4.5 3.2 12.5 8l-8 4.8z" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}

export function StopIcon() {
  return (
    <ActionSvg>
      <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}

/** Formatar — linhas alinhadas com recuo. */
export function FormatIcon() {
  return (
    <ActionSvg>
      <path d="M2.5 4h11 M2.5 8h7 M2.5 12h9" />
    </ActionSvg>
  );
}

/** Plano de execução — árvore de nós ramificada. */
export function PlanIcon() {
  return (
    <ActionSvg>
      <circle cx="4" cy="3.5" r="1.6" />
      <circle cx="12" cy="8" r="1.6" />
      <circle cx="4" cy="12.5" r="1.6" />
      <path d="M5.4 4.4 10.6 7.2 M5.4 11.6 10.6 8.8" />
    </ActionSvg>
  );
}

/** Plano real — árvore + pulso (executa de verdade). */
export function PlanRealIcon() {
  return (
    <ActionSvg>
      <circle cx="3.6" cy="4" r="1.4" />
      <circle cx="3.6" cy="12" r="1.4" />
      <path d="M5 4.6 8 8 5 11.4" />
      <path d="M8 8h1.7l1-2 1.4 4 1-2h1.4" />
    </ActionSvg>
  );
}

/** Nova janela / destacar grid — janela com seta saindo. */
export function DetachIcon() {
  return (
    <ActionSvg>
      <path d="M8.5 2.5H3.2A1.2 1.2 0 0 0 2 3.7v9.1A1.2 1.2 0 0 0 3.2 14h9.1a1.2 1.2 0 0 0 1.2-1.2V7.5" />
      <path d="M9.5 6.5 14 2M14 2h-3.3M14 2v3.3" />
    </ActionSvg>
  );
}

/** Copiloto (IA) — asa/faísca do beltran. */
export function CopilotIcon() {
  return (
    <ActionSvg>
      <path d="M8 2.2c1.6 3 3.4 4.6 5.8 5.3-2.4.8-4.2 2.4-5.8 5.3-1.6-3-3.4-4.5-5.8-5.3C4.6 6.8 6.4 5.2 8 2.2z" />
      <path d="M12.6 2.4 13 3.6l1.2.4-1.2.4-.4 1.2-.4-1.2L11 4l1.2-.4z" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}

/** Monitor de atividade — onda de pulso. */
export function ActivityIcon() {
  return (
    <ActionSvg>
      <path d="M1.8 8h2.6l1.6-4 2.4 8 1.6-4h2.2" />
    </ActionSvg>
  );
}

/** Consulta salva — marcador/bookmark. */
export function BookmarkIcon({ filled = false }: { filled?: boolean }) {
  return (
    <ActionSvg>
      <path
        d="M4 2.6h8a.6.6 0 0 1 .6.6v10.2l-4.6-3-4.6 3V3.2a.6.6 0 0 1 .6-.6z"
        fill={filled ? "currentColor" : "none"}
      />
    </ActionSvg>
  );
}

/** Histórico de consultas — relógio com seta de «voltar». */
export function ClockIcon() {
  return (
    <ActionSvg>
      <path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8" />
      <path d="M2.4 2.6v2.2h2.2" />
      <path d="M8 5.2V8l2 1.4" />
    </ActionSvg>
  );
}

/** Caderno (Doc) — livro/notebook, para abas e painel de Cadernos. */
export function NotebookIcon() {
  return (
    <ActionSvg size={14}>
      <path d="M4 2.5h8.2a.8.8 0 0 1 .8.8v9.4a.8.8 0 0 1-.8.8H4a1.3 1.3 0 0 1 0-2.6h7.8" />
      <path d="M4 2.5A1.3 1.3 0 0 0 2.7 3.8v8.7" />
      <path d="M6 5.4h4.4M6 7.6h4.4" />
    </ActionSvg>
  );
}

/** Copiar — duas folhas sobrepostas. */
export function CopyIcon() {
  return (
    <ActionSvg size={13}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.3" />
      <path d="M10.5 5.5V3.7a1.2 1.2 0 0 0-1.2-1.2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" />
    </ActionSvg>
  );
}

/** Nova aba/consulta — "+" dentro de um doc. */
export function NewTabIcon() {
  return (
    <ActionSvg>
      <path d="M8 3.5v9M3.5 8h9" />
    </ActionSvg>
  );
}

/** Agentes de IA (MCP) — a silhueta do dachshund do logo, com a coleira na
 *  cor da marca. Assinatura de tudo que é agente: aba, menu, aprovação. */
export function AgentIcon({ size = 19 }: { size?: number }) {
  return (
    <svg className="act-icon agent-icon" width={size} height={size} viewBox="4 6 172 90" aria-hidden>
      <path d="M24 50 Q9 40 8 20" fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="round" />
      <rect x="32" y="62" width="11" height="28" rx="5.5" fill="currentColor" />
      <rect x="52" y="62" width="11" height="28" rx="5.5" fill="currentColor" />
      <rect x="96" y="62" width="11" height="28" rx="5.5" fill="currentColor" />
      <rect x="116" y="62" width="11" height="28" rx="5.5" fill="currentColor" />
      <rect x="18" y="36" width="112" height="36" rx="18" fill="currentColor" />
      <circle cx="132" cy="42" r="19" fill="currentColor" />
      <rect x="140" y="38" width="34" height="16" rx="8" fill="currentColor" />
      <rect x="106" y="32" width="10" height="44" rx="4" fill="var(--brand-collar)" />
    </svg>
  );
}

/** Aba fixada — alfinete. */
export function PinIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M9.6 2.4 13.6 6.4M11.8 4.2 9 7l-3-.4-1.4 1.4 3.4 3.4L9.4 10 9 7" />
      <path d="M6.3 9.7 2.6 13.4" />
    </ActionSvg>
  );
}

/** Configurações — dois controles deslizantes. */
export function SettingsIcon() {
  return (
    <ActionSvg>
      <path d="M2.5 4.8h6M12.2 4.8h1.3M2.5 11.2h1.3M7.5 11.2h6" />
      <circle cx="10.4" cy="4.8" r="1.7" />
      <circle cx="5.6" cy="11.2" r="1.7" />
    </ActionSvg>
  );
}

/** Somente leitura — cadeado. */
export function LockIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <rect x="3.4" y="7.1" width="9.2" height="6.4" rx="1.4" />
      <path d="M5.5 7.1V5.3a2.5 2.5 0 0 1 5 0v1.8" />
    </ActionSvg>
  );
}

/** Chave primária / chave de API — chave de traço (o KeyIcon colorido é do explorer). */
export function KeyLineIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <circle cx="5.2" cy="8" r="2.6" />
      <path d="M7.8 8h5.8M11.4 8v2.1M13.6 8v1.5" />
    </ActionSvg>
  );
}

/** Chave estrangeira — elos. */
export function LinkIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M6.6 9.4 9.4 6.6" />
      <path d="M7.4 4.8 8.6 3.6a2.6 2.6 0 0 1 3.8 3.8l-1.2 1.2" />
      <path d="M8.6 11.2 7.4 12.4a2.6 2.6 0 0 1-3.8-3.8l1.2-1.2" />
    </ActionSvg>
  );
}

/** Aviso — triângulo. */
export function WarnIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M7.1 2.9a1 1 0 0 1 1.8 0l5.2 9.4a1 1 0 0 1-.9 1.5H2.8a1 1 0 0 1-.9-1.5z" />
      <path d="M8 6.4v3" />
      <circle cx="8" cy="11.5" r=".8" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}

/** Dica — lâmpada. */
export function BulbIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M6 11.2c0-1.3-2.2-2.2-2.2-4.6a4.2 4.2 0 0 1 8.4 0c0 2.4-2.2 3.3-2.2 4.6z" />
      <path d="M6.3 13.6h3.4" />
    </ActionSvg>
  );
}

/** Nova versão — seta para cima no círculo. */
export function UpdateIcon() {
  return (
    <ActionSvg>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 10.9V5.3M5.6 7.6 8 5.2l2.4 2.4" />
    </ActionSvg>
  );
}

/** Apagar — lixeira. */
export function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M2.8 4.5h10.4M6.3 4.5V3.1h3.4v1.4" />
      <path d="M4.2 4.5l.7 8.5a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.7-8.5" />
    </ActionSvg>
  );
}

/** Favorito — estrela (cheia quando marcada). */
export function StarIcon({ filled = false, size = 13 }: { filled?: boolean; size?: number }) {
  return (
    <ActionSvg size={size}>
      <path
        d="M8 2.3l1.7 3.5 3.8.6-2.8 2.6.7 3.8L8 11l-3.4 1.8.7-3.8-2.8-2.6 3.8-.6z"
        fill={filled ? "currentColor" : "none"}
      />
    </ActionSvg>
  );
}

/** Todas as pastas — pastas empilhadas. */
export function FoldersIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M2 5.2V3.6a1 1 0 0 1 1-1h2.6l1.2 1.2H11" />
      <path d="M3.6 6.1a1 1 0 0 1 1-1h2.5L8.4 6.4h4.6a1 1 0 0 1 1 1v4.8a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1z" />
    </ActionSvg>
  );
}

/** Catálogo de servidores MCP — cubo/pacote. */
export function CatalogIcon() {
  return (
    <ActionSvg size={14}>
      <path d="M8 1.9 13.3 5v6L8 14.1 2.7 11V5z" />
      <path d="M8 8v6M8 8l5.2-3M8 8 2.8 5" />
    </ActionSvg>
  );
}

/** Exportar/baixar — seta para a bandeja. */
export function DownloadIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M8 2.6v7.2M5.2 7.2 8 10l2.8-2.8M3 13.2h10" />
    </ActionSvg>
  );
}

/** Editar — lápis. */
export function EditIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M10.4 3.2 12.8 5.6 5.6 12.8 2.8 13.2 3.2 10.4z" />
      <path d="M9.2 4.4 11.6 6.8" />
    </ActionSvg>
  );
}

export function CategoryIcon({ k, look }: { k: CategoryKey; look?: ObjectLook }) {
  // Engines de comando reusam a categoria "tables": o desenho segue o que o objeto É.
  if (look === "collection")
    return (
      <Svg color={C.view}>
        {/* documento com canto dobrado e chaves { } — coleção de documentos, não tabela */}
        <path d="M3.5 2.2h6l3 3v8.6a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" fill="currentColor" fillOpacity="0.16" {...S} />
        <path d="M9.5 2.2v3h3" {...S} />
        <path d="M6.6 7.6c-.9 0-.9.5-.9 1.1s0 1.1-.8 1.1c.8 0 .8.5.8 1.1s0 1.1.9 1.1 M9.4 7.6c.9 0 .9.5.9 1.1s0 1.1.8 1.1c-.8 0-.8.5-.8 1.1s0 1.1-.9 1.1" {...S} strokeWidth={1.1} />
      </Svg>
    );
  if (look === "topic")
    return (
      <Svg color={C.event}>
        {/* fluxo de mensagens: trilhas com seta */}
        <path d="M2 4.5h9 M2 8h11 M2 11.5h7" {...S} />
        <path d="M11.5 2.8 13.2 4.5l-1.7 1.7 M12.5 9.8l1.7 1.7-1.7 1.7" {...S} />
      </Svg>
    );
  if (look === "kv")
    return (
      <Svg color={C.proc}>
        <circle cx="5.3" cy="10.7" r="2.8" fill="currentColor" fillOpacity="0.2" {...S} strokeWidth={1.5} />
        <path d="M7.3 8.7 13.3 2.7 M11.2 4.8l1.7 1.7 M9.6 6.4l1.2 1.2" {...S} strokeWidth={1.5} />
      </Svg>
    );
  switch (k) {
    case "tables":
      return (
        <Svg color={C.table}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.6" {...S} />
          <path d="M2.7 3.2h10.6V6H2.7z" fill="currentColor" fillOpacity="0.35" />
          <path d="M2 6h12 M2 9.7h12 M6.5 6v7.5" {...S} />
        </Svg>
      );
    case "views":
      return (
        <Svg color={C.view}>
          <path d="M1.8 8c1.6-3 3.7-4.5 6.2-4.5S12.6 5 14.2 8c-1.6 3-3.7 4.5-6.2 4.5S3.4 11 1.8 8z" {...S} />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </Svg>
      );
    case "matviews":
      return (
        <Svg color={C.matview}>
          <path d="M1.8 8c1.6-3 3.7-4.5 6.2-4.5S12.6 5 14.2 8c-1.6 3-3.7 4.5-6.2 4.5S3.4 11 1.8 8z" fill="currentColor" fillOpacity="0.25" {...S} />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </Svg>
      );
    case "foreign_tables":
      return (
        <Svg color={C.foreign}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.6" {...S} strokeDasharray="2.4 1.8" />
          <path d="M2 6h12" {...S} />
        </Svg>
      );
    case "functions":
      return <Badge color={C.func} letter="f" />;
    case "procedures":
      return <Badge color={C.proc} letter="p" />;
    case "sequences":
      return <Badge color={C.seq} letter="#" />;
    case "types":
      return <Badge color={C.type} letter="T" />;
    case "triggers":
      return (
        <Svg color={C.trigger}>
          <path d="M8.8 1.8 4.2 9h3l-1 5.2L11.8 7h-3z" fill="currentColor" fillOpacity="0.3" {...S} strokeWidth={1.2} />
        </Svg>
      );
    case "events":
      return (
        <Svg color={C.event}>
          <circle cx="8" cy="8.5" r="5" {...S} />
          <path d="M8 5.6v2.9l2.1 1.5 M6 1.8h4" {...S} />
        </Svg>
      );
  }
}

/** Mais ações — três pontos (menu de um nó). */
export function MoreIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}

/** Recarregar — seta circular. */
export function RefreshIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 2.8v2.6h-2.6" />
    </ActionSvg>
  );
}

/** Abre um menu — chevron para baixo. */
export function ChevronDownIcon({ size = 11 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M4 6l4 4 4-4" />
    </ActionSvg>
  );
}

/** Topologia — nó primário ligado a duas réplicas. */
export function TopologyIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <rect x="1.8" y="6" width="4" height="4" rx="1" />
      <rect x="10.2" y="2.2" width="4" height="4" rx="1" />
      <rect x="10.2" y="9.8" width="4" height="4" rx="1" />
      <path d="M5.8 8h2.2M8 4.2v7.6M8 4.2h2.2M8 11.8h2.2" />
    </ActionSvg>
  );
}

/* ---- Ícones de chrome: substituem os caracteres de texto (▸ ▾ × ＋ ⤢ ⏻ ⇆ …) que variavam de
   fonte para fonte. Mesma família (ActionSvg, traço 1.6, currentColor). ---- */

/** Seta de expandir/recolher (árvores e seções): aponta para a direita e gira 90° quando aberta. */
export function Chevron({ open = false, size = 10 }: { open?: boolean; size?: number }) {
  return (
    <span className={`chev${open ? " open" : ""}`} aria-hidden>
      <ActionSvg size={size}>
        <path d="M6 3.5 10.5 8 6 12.5" />
      </ActionSvg>
    </span>
  );
}

/** Fechar — X. */
export function CloseIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </ActionSvg>
  );
}

/** Adicionar — +. */
export function PlusIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M8 3v10M3 8h10" />
    </ActionSvg>
  );
}

/** Diminuir — −. */
export function MinusIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M3 8h10" />
    </ActionSvg>
  );
}

/** Abrir em tela cheia / biblioteca completa — cantos para fora. */
export function ExpandIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
    </ActionSvg>
  );
}

/** Desligar / revogar — símbolo de energia. */
export function PowerIcon({ size = 13 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M8 2v5.5" />
      <path d="M4.6 4.4a5 5 0 1 0 6.8 0" />
    </ActionSvg>
  );
}

/** Conectar — tomada. */
export function PlugIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3" />
    </ActionSvg>
  );
}

/** Recolher a barra lateral — painel com a coluna da esquerda. */
export function SidebarIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <rect x="2" y="3" width="12" height="10" rx="1.6" />
      <path d="M6.2 3v10" />
    </ActionSvg>
  );
}

/** Abas na vertical — lista de linhas à esquerda. */
export function VerticalTabsIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <rect x="2" y="3" width="4" height="2.6" rx=".8" />
      <rect x="2" y="7" width="4" height="2.6" rx=".8" />
      <rect x="2" y="11" width="4" height="2.2" rx=".8" />
      <path d="M8.5 3v10" />
    </ActionSvg>
  );
}

/** Comparar (diff) — duas colunas com setas opostas. */
export function DiffIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M2.5 5.5h9M9 3l2.5 2.5L9 8M13.5 10.5h-9M7 8l-2.5 2.5L7 13" />
    </ActionSvg>
  );
}

/** Ver como gráfico — barras. */
export function ChartIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5" />
    </ActionSvg>
  );
}

/** Ver como tabela — grade. */
export function GridIcon({ size = 14 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <rect x="2" y="3" width="12" height="10" rx="1.4" />
      <path d="M2 6.5h12M2 10h12M6.5 3v10" />
    </ActionSvg>
  );
}

/** Confirmado — check. */
export function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M3 8.5 6.5 12 13 4.5" />
    </ActionSvg>
  );
}

/** Abrir/seguir — seta saindo para cima e à direita. */
export function ArrowOutIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M5 11 11 5M6 5h5v5" />
    </ActionSvg>
  );
}

/** Executar célula — play vazado. */
export function PlayIcon({ size = 12 }: { size?: number }) {
  return (
    <ActionSvg size={size}>
      <path d="M5 3.5 12 8l-7 4.5z" fill="currentColor" stroke="none" />
    </ActionSvg>
  );
}
