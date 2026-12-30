import { useState } from "react";
import type { HaPlan } from "../haactions";
import { formatLag, type HaNode, type Topo } from "../topoload";
import { agGroupChips, mapColumns, mapLanes, nodeTone, roleLabel, splitActions } from "../topomap";
import { t } from "../i18n";
import { ContextMenu, type MenuState } from "./ContextMenu";
import { MoreIcon } from "./Icons";

interface Props {
  topo: Topo;
  actionsOf: (node: HaNode) => HaPlan[];
  onAction: (plan: HaPlan) => void;
}

/**
 * Mapa do cluster: quem escreve à esquerda, as réplicas à direita ligadas a ele (linha
 * cheia = síncrona, tracejada = assíncrona, vermelha = fora). Cada nó é um cartão com os
 * fatos no vocabulário do motor e a ação principal; o resto fica no menu «⋯». Com vários
 * AGs, uma faixa por grupo, cada uma com o seu primário.
 */
export function TopologyMap({ topo, actionsOf, onAction }: Props) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const lanes = mapLanes(topo);

  const card = (node: HaNode) => {
    const tone = nodeTone(node);
    const { main, more } = splitActions(actionsOf(node));
    const facts = node.facts ?? [
      { label: t("topo.map.state"), value: node.state || "?", tone: tone === "ok" ? ("ok" as const) : ("bad" as const) },
      ...(node.role === "primary" ? [] : [{ label: t("topo.map.lag"), value: formatLag(node.lag, topo.lagUnit) }]),
    ];
    return (
      <article key={node.name} className={`tm-node ${node.role === "primary" ? "writer" : "reader"} ${tone}${node.local ? " local" : ""}`}>
        <header className="tm-node-head">
          <span className={`tm-dot ${tone}`} aria-hidden />
          <span className="tm-node-name" title={node.name}>
            {node.group && lanes.length > 1 ? node.name.slice(node.group.length + 1) : node.name}
          </span>
          {node.local && <span className="tm-here">{t("topo.map.here")}</span>}
          <span className="tm-role">{roleLabel(topo.kind, node)}</span>
        </header>
        {(node.address || (node.tags?.length ?? 0) > 0) && (
          <div className="tm-sub">
            {node.address && <span className="tm-addr">{node.address}</span>}
            {node.tags?.map((tag) => (
              <span key={tag.text} className={`tm-tag${tag.tone ? ` ${tag.tone}` : ""}`}>
                {tag.text}
              </span>
            ))}
          </div>
        )}
        <dl className="tm-facts">
          {facts.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd className={f.tone ?? undefined}>{f.value}</dd>
            </div>
          ))}
        </dl>
        {(main || more.length > 0) && (
          <footer className="tm-node-actions">
            {main && (
              <button className="tm-btn" title={main.title} onClick={() => onAction(main)}>
                {main.short}
              </button>
            )}
            {more.length > 0 && (
              <button
                className="tm-btn tm-more"
                aria-label={t("topo.map.more", { node: node.name })}
                title={t("topo.map.more", { node: node.name })}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({
                    x: r.left,
                    y: r.bottom + 4,
                    items: more.map((p) => ({ label: p.title, danger: p.danger, onClick: () => onAction(p) })),
                  });
                }}
              >
                <MoreIcon />
              </button>
            )}
          </footer>
        )}
      </article>
    );
  };

  const map = (nodes: HaNode[]) => {
    const { writers, replicas } = mapColumns(nodes);
    const twoSides = writers.length > 0 && replicas.length > 0;
    return (
      <div className={`tm-map${twoSides ? "" : " single"}`}>
        {writers.length > 0 && <div className="tm-writers">{writers.map(card)}</div>}
        {replicas.length > 0 && (
          <div className="tm-replicas">
            {replicas.map((n) => (
              <div key={n.name} className={`tm-row ${nodeTone(n)}${n.sync || n.tags?.some((x) => x.tone === "accent") ? " sync" : ""}`}>
                {card(n)}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {lanes.length === 1
        ? map(lanes[0].nodes)
        : lanes.map(({ group, nodes }) => (
            <section key={group!.name} className="tm-lane" aria-label={group!.name}>
              <header className="tm-lane-head">
                <span className="tm-lane-name">{group!.name}</span>
                {agGroupChips(group!).map((c) => (
                  <span key={c.label} className="topo-chip">
                    <span className="k">{c.label}</span>
                    <span className="v">{c.value}</span>
                  </span>
                ))}
              </header>
              {map(nodes)}
            </section>
          ))}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}
