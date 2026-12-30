/** Nome da aba com o número de desempate («clientes · 28») separado: o nome corta com «…» e o
 *  número fica sempre à vista — é ele que diferencia abas no mesmo objeto. */
export function TabName({ text }: { text: string }) {
  const m = /^(.*) · (\d+)$/.exec(text);
  if (!m) return <span className="tab-name">{text}</span>;
  return (
    <>
      <span className="tab-name">{m[1]}</span>
      <span className="tab-num">{m[2]}</span>
    </>
  );
}
