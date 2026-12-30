// Modelos de Gate para o assistente: um clique define política de escrita, tempo limite e limites por hora.
// São PONTOS DE PARTIDA — a pessoa continua podendo editar tudo no Gate depois.

import type { Gate, GateEnvironment, GateWrites } from "./gates";
import { effectiveWrites } from "./gates";
import type { MessageKey } from "./i18n";

export type GateTemplateId = "custom" | "analyst" | "support" | "dev";

export interface GateTemplate {
  id: GateTemplateId;
  label: MessageKey;
  hint: MessageKey;
  writes: GateWrites;
  timeoutSecs?: number;
  maxQueriesPerHour?: number;
  maxRowsPerHour?: number;
  tone: "ok" | "warn" | "danger";
}

export const GATE_TEMPLATES: GateTemplate[] = [
  { id: "analyst", label: "gates.tpl.analyst", hint: "gates.tpl.analystHint", writes: "block", timeoutSecs: 60, maxQueriesPerHour: 200, maxRowsPerHour: 200_000, tone: "ok" },
  { id: "support", label: "gates.tpl.support", hint: "gates.tpl.supportHint", writes: "approve", timeoutSecs: 30, maxQueriesPerHour: 100, maxRowsPerHour: 50_000, tone: "warn" },
  { id: "dev", label: "gates.tpl.dev", hint: "gates.tpl.devHint", writes: "allow", timeoutSecs: 120, tone: "danger" },
  { id: "custom", label: "gates.tpl.custom", hint: "gates.tpl.customHint", writes: "block", tone: "ok" },
];

export const templateById = (id: GateTemplateId): GateTemplate => GATE_TEMPLATES.find((t) => t.id === id) ?? GATE_TEMPLATES[GATE_TEMPLATES.length - 1];

/** Política que o modelo realmente dá nesse ambiente (produção nunca tem escrita livre → aprova). */
export function templateWrites(id: GateTemplateId, environment: GateEnvironment | undefined): GateWrites {
  const w = templateById(id).writes;
  return effectiveWrites({ writes: w, environment }) === "block" && w === "allow" ? "approve" : effectiveWrites({ writes: w, environment });
}

/** Campos do Gate que o modelo preenche (sem a política de escrita, que o assistente trata à parte). */
export function templatePatch(id: GateTemplateId): Partial<Pick<Gate, "timeoutSecs" | "maxQueriesPerHour" | "maxRowsPerHour">> {
  const t = templateById(id);
  const out: Partial<Pick<Gate, "timeoutSecs" | "maxQueriesPerHour" | "maxRowsPerHour">> = {};
  if (t.timeoutSecs !== undefined) out.timeoutSecs = t.timeoutSecs;
  if (t.maxQueriesPerHour !== undefined) out.maxQueriesPerHour = t.maxQueriesPerHour;
  if (t.maxRowsPerHour !== undefined) out.maxRowsPerHour = t.maxRowsPerHour;
  return out;
}
