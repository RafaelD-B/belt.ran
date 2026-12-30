import React from "react";
import ReactDOM from "react-dom/client";
// Monaco empacotado localmente (offline, sem CDN) — precisa vir antes do App.
import "./monaco-setup";
// Fonte única do app — UI, editor e dados (empacotada, offline; só o subconjunto latino,
// que cobre o pt-BR/es/en, para não inflar o bundle).
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-400-italic.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import App from "./App";
import { BlueLightOverlay } from "./components/BlueLight";
import { ResultsWindow } from "./ResultsWindow";
import { applyTheme, loadTheme } from "./theme";
import { initPlatform } from "./platform";
import { applyDensity, readDensity } from "./density";
import { installTooltips } from "./tooltips";

// Aplica o tema também na janela destacada (lê o mesmo localStorage).
applyTheme(loadTheme());
applyDensity(readDensity());
// Interface neutra de desktop (abas numa linha, chrome sem gradiente/pílula, cabeçalho de painel único).
document.documentElement.dataset.ui = "neutral";
// Dicas ao passar o mouse (o WKWebView do macOS não mostra o `title` nativo).
installTooltips();

// A janela de resultados destacada é o mesmo bundle com ?view=results.
const isResultsWindow =
  new URLSearchParams(window.location.search).get("view") === "results";

// Resolve o SO real (Rust) antes de renderizar, para os atalhos já nascerem com
// o modificador certo. Falha/timeout cai na heurística — nunca trava o boot.
void initPlatform().finally(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      {isResultsWindow ? <ResultsWindow /> : <App />}
      <BlueLightOverlay />
    </React.StrictMode>,
  );
});
