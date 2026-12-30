# Auditorias do QA visual

Rodam no App REAL no navegador (backend Tauri simulado): `npm run qa`, depois cole o script no console
(ou use a ferramenta de execução de JavaScript do navegador). Cada um devolve uma lista; vazia = ok.

| Script | O que acha |
|---|---|
| `contrast-audit.js` | texto com contraste WCAG < 4.5:1 (3:1 para texto grande), compondo fundos translúcidos |
| `layout-audit.js` | container colapsado (altura 0 com conteúdo), rolagem horizontal da página, texto cortado sem reticências, controle fora da janela |

Rode nos três temas (`document.documentElement.dataset.theme = "light" | "beltran" | "contrast"`) e nas telas:
principal, grid com resultados, atividade dos agentes, formulário de Gate, assistente de Gate, paleta (⌘K),
configurações, caderno.

Teste de pixels (captura e comparação) precisa de um navegador de teste (Playwright/Chromium, ~150 MB de download):
ainda não está no projeto.
