# Avisos de terceiros (Third-Party Notices)

O belt.ran é distribuído sob a licença MIT (ver [LICENSE](LICENSE)) e incorpora
componentes de terceiros distribuídos sob suas próprias licenças. Os avisos
abaixo são preservados conforme exigido por essas licenças. A lista **exaustiva**
de dependências (npm + Rust) e suas licenças está em
[LICENSES-FULL.md](LICENSES-FULL.md).

## Resumo de conformidade

Todas as dependências são de **licenças permissivas** (MIT, Apache-2.0, BSD, ISC,
Zlib, Unicode, domínio público) ou **MPL-2.0**. **Não há** GPL/AGPL/LGPL de
copyleft forte que exija abrir o código do belt.ran.

- **MPL-2.0** (ex.: `cssparser`, `selectors`, `dtoa-short`, `option-ext`,
  `dompurify`): copyleft **por arquivo** — só obriga a compartilhar se você
  **modificar o código-fonte daquele componente**. Usados sem modificação, como
  dependências, não impõem nada além de preservar seus avisos.
- Licenças com opção (`... OR ...`): adotamos a alternativa permissiva.

Um relatório detalhado por pacote pode ser regenerado com `cargo about` (Rust) e
um checador de licenças npm.

---

## Miriam Libre (fonte da interface)

A fonte da UI do belt.ran é a Miriam Libre, sob a **SIL Open Font License 1.1**.

```
Copyright 2023 The Miriam Libre Project Authors
(https://github.com/simoncozens/Miriam-Libre/)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is available with a FAQ at: https://scripts.sil.org/OFL
```

O texto completo da OFL 1.1 acompanha o pacote
`@fontsource/miriam-libre` (arquivo `LICENSE`).

---

## Componentes principais

- **Tauri** — MIT / Apache-2.0 — https://tauri.app
- **Monaco Editor** — MIT (Microsoft) — https://github.com/microsoft/monaco-editor
- **React** — MIT (Meta) — https://react.dev

Ver [LICENSES-FULL.md](LICENSES-FULL.md) para a relação completa.
