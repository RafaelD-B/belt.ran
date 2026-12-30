// Densidade da interface: «compacta» (padrão) ou «confortável» (o
// espaçamento antigo, mais arejado). Vira `data-density` no <html>; o CSS lê os tokens
// (--row-h, --toolbar-h…) em App.css. Preferência local de cada pessoa (não vai para o time).

export type Density = "compact" | "comfortable";

const KEY = "beltran.density";

export function readDensity(): Density {
  try {
    return localStorage.getItem(KEY) === "comfortable" ? "comfortable" : "compact";
  } catch {
    return "compact";
  }
}

export function applyDensity(d: Density): void {
  if (typeof document === "undefined") return;
  if (d === "comfortable") document.documentElement.dataset.density = "comfortable";
  else delete document.documentElement.dataset.density;
}

export function setDensity(d: Density): void {
  try {
    localStorage.setItem(KEY, d);
  } catch {
    /* sem storage: vale só nesta sessão */
  }
  applyDensity(d);
}
