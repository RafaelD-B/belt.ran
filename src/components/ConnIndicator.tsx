import { connLabel } from "../connlabel";

interface Props {
  conn: string;
  database?: string;
  connected: boolean;
  /** Cor da conexão (`--conn`) para distinguir prod/dev à primeira vista. */
  color?: string | null;
}

/** "Você está aqui": conexão ▸ banco da aba ativa, tingido pela cor da conexão. */
export function ConnIndicator({ conn, database, connected, color }: Props) {
  const label = connLabel(conn, database, connected);
  return (
    <span
      className={`conn-indicator ${connected ? "is-connected" : "is-disconnected"}`}
      style={color ? ({ "--conn": color } as React.CSSProperties) : undefined}
      title={label}
    >
      {label}
    </span>
  );
}
