import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { agentAudit } from "./api";
import { auditToResultSet } from "./agentaudit";
import { toCsv } from "./export";
import type { Gate } from "./gates";

/** Exporta a atividade de UM Gate em CSV. `"empty"` = nada registrado; `null` = o usuário cancelou. */
export async function exportGateActivity(gate: Pick<Gate, "id" | "name">): Promise<string | "empty" | null> {
  const entries = (await agentAudit(50_000)).filter((e) => e.connection_id === gate.id);
  if (entries.length === 0) return "empty";
  const slug = gate.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "gate";
  const path = await save({ defaultPath: `${slug}-atividade.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return null;
  await invoke("save_text_file", { path, content: toCsv(auditToResultSet(entries)) });
  return path;
}
