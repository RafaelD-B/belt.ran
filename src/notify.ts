// Notificações de SO (via tauri-plugin-notification). Pede permissão na 1ª vez;
// se negada, não envia (o feed in-app segue funcionando). Defensivo: qualquer
// falha (fora do Tauri, permissão indisponível) é silenciosa.
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

let granted: boolean | null = null;

/** Garante a permissão de notificação (pede na 1ª vez). Exportada para o app
 *  poder pedir proativamente (ex.: ao abrir o painel de Insights), em vez de só
 *  na primeira notificação. Segura para chamar várias vezes (cacheia). */
export async function ensureNotifyPermission(): Promise<boolean> {
  if (granted != null) return granted;
  try {
    if (await isPermissionGranted()) {
      granted = true;
    } else {
      granted = (await requestPermission()) === "granted";
    }
  } catch {
    granted = false;
  }
  return granted;
}

/** Envia uma notificação de SO (título + corpo). No-op se sem permissão. */
export async function notify(title: string, body: string): Promise<void> {
  if (!(await ensureNotifyPermission())) return;
  try {
    sendNotification({ title, body });
  } catch {
    /* silencioso */
  }
}
