#!/usr/bin/env node
// Gera o par de chaves Ed25519 das licenças do belt.ran.
//
//   node scripts/license/keygen.mjs ~/.beltran-license/private.pem
//
// A chave PRIVADA vai para o arquivo indicado (fora do repositório!) e assina as
// licenças (issue.mjs). A PÚBLICA é impressa como array Rust para colar em
// `PUBLIC_KEY` (src-tauri/src/license.rs). Trocar o par invalida todas as licenças
// já emitidas — só faça isso se a privada vazar.

import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const out = process.argv[2];
if (!out) {
  console.error("uso: node scripts/license/keygen.mjs <caminho/private.pem>");
  process.exit(1);
}
const path = resolve(out.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
if (existsSync(path)) {
  console.error(`${path} já existe — não sobrescrevo uma chave privada.`);
  process.exit(1);
}

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });

const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
const hex = [...raw].map((b) => `0x${b.toString(16).padStart(2, "0")}`);
console.log(`chave privada: ${path}`);
console.log("PUBLIC_KEY para src-tauri/src/license.rs:");
console.log(`const PUBLIC_KEY: [u8; 32] = [\n    ${hex.slice(0, 16).join(", ")},\n    ${hex.slice(16).join(", ")},\n];`);
