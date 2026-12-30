import { describe, it, expect } from "vitest";
import { renderMarkdown } from "./notebookmd";

describe("renderMarkdown", () => {
  it("não injeta atributo de evento a partir de aspas na URL do link", () => {
    // Payload F-01 realista: sem espaço (a regex rejeita), só a `"` — que
    // sobrevive ao escape — quebraria o href e viraria atributo `onmouseover`.
    const html = renderMarkdown('[x](https://a/"onmouseover="alert)');
    // assinatura da injeção: uma aspa seguida de um atributo on*=
    expect(html).not.toMatch(/"\s*on\w+\s*=/i);
    // a aspa da URL foi neutralizada (codificada), não encerra o atributo
    expect(html).toContain("%22");
    expect(html).toContain("<a ");
  });

  it("não transforma esquema não-http (javascript:/data:) em link", () => {
    expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("<a ");
    expect(renderMarkdown("[y](data:text/html,<script>1</script>)")).not.toContain("<a ");
  });

  it("escapa HTML antes de formatar", () => {
    const html = renderMarkdown("a < b & c > d");
    expect(html).toContain("a &lt; b &amp; c &gt; d");
    expect(html).not.toContain("<b ");
  });

  it("mantém link http(s) legítimo funcionando", () => {
    const html = renderMarkdown("[docs](https://example.com/x)");
    expect(html).toContain('href="https://example.com/x"');
    expect(html).toContain('rel="noreferrer"');
  });
});
