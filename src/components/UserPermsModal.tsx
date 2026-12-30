import { ModalHead } from "./ui/Form";
import { ENGINES } from "../engines";
import { KeyIcon } from "./ui/icons";
import { useState } from "react";
import type { DbUser } from "../catalog";
import type { ConnectionProfile } from "../types";
import { t } from "../i18n";
import { modalA11y } from "../modala11y";

interface Props {
  profile: ConnectionProfile;
  user: DbUser;
  namespaces: string[];
  onOpenSql: (sql: string) => void;
  onClose: () => void;
}

const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

export function UserPermsModal({ profile, user, namespaces, onOpenSql, onClose }: Props) {
  const [scope, setScope] = useState(namespaces[0] ?? "public");
  const [checked, setChecked] = useState<Set<string>>(new Set(["SELECT"]));
  const [action, setAction] = useState<"grant" | "revoke">("grant");

  const toggle = (p: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      next.has(p) ? next.delete(p) : next.add(p);
      return next;
    });

  const build = (): string => {
    const privs = [...checked];
    if (privs.length === 0) return `-- ${t("perms.pickOne")}\n`;
    const list = privs.join(", ");
    const verb = action === "grant" ? "GRANT" : "REVOKE";
    const prep = action === "grant" ? "TO" : "FROM";

    if (profile.driver === "postgres") {
      const role = `"${user.name}"`;
      return [
        `-- ${t("perms.allTables", { verb, scope })}`,
        `${verb} ${list} ON ALL TABLES IN SCHEMA "${scope}" ${prep} ${role};`,
        action === "grant" ? `GRANT USAGE ON SCHEMA "${scope}" TO ${role};` : "",
        `-- ${t("perms.future")}:`,
        `ALTER DEFAULT PRIVILEGES IN SCHEMA "${scope}" ${verb} ${list} ON TABLES ${prep} ${role};`,
        "",
      ]
        .filter((l) => l !== "")
        .join("\n");
    }
    const acct = `'${user.name}'@'${user.host ?? "%"}'`;
    return [
      `${verb} ${list} ON \`${scope}\`.* ${prep} ${acct};`,
      "FLUSH PRIVILEGES;",
      "",
    ].join("\n");
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" ref={modalA11y} onMouseDown={(e) => e.stopPropagation()}>
        <ModalHead
          icon={<KeyIcon />}
          title={
            <>
              {t("grants.title", { name: user.name })}
              <span className="driver-badge">{ENGINES[profile.driver].badge}</span>
            </>
          }
          subtitle={profile.name}
        />

        <div className="driver-toggle">
          <button className={action === "grant" ? "active" : ""} onClick={() => setAction("grant")}>
            {t("perms.grant")}
          </button>
          <button className={action === "revoke" ? "active" : ""} onClick={() => setAction("revoke")}>
            {t("perms.revoke")}
          </button>
        </div>

        <label>
          {profile.driver === "postgres" ? "Schema" : "Database"}
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            {namespaces.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>

        <div className="perms-grid">
          {PRIVS.map((p) => (
            <label key={p} className="check-row">
              <input type="checkbox" checked={checked.has(p)} onChange={() => toggle(p)} />
              {p}
            </label>
          ))}
        </div>

        <pre className="designer-preview">{build()}</pre>

        <div className="modal-actions">
          <button onClick={onClose}>{t("toolbar.cancel")}</button>
          <div style={{ flex: 1 }} />
          <button
            className="primary"
            onClick={() => {
              onOpenSql(build());
              onClose();
            }}
            title={t("perms.openHint")}
          >
            {t("perms.openSql")}
          </button>
        </div>
      </div>
    </div>
  );
}
