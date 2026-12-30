#!/usr/bin/env node
// Emite uma chave de licença do belt.ran, assinada com a chave privada Ed25519.
//
//   node scripts/license/issue.mjs --key ~/.beltran-license/private.pem \
//        --sub "Fulano <fulano@empresa.com>" [--features dba] [--days 365]
//
// Sem --days a licença é perpétua. Imprime a chave `BELT1-…` para enviar ao cliente.

import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const keyPath = arg("key");
const sub = arg("sub");
if (!keyPath || !sub) {
  console.error('uso: node scripts/license/issue.mjs --key <private.pem> --sub "<titular>" [--features dba] [--days N]');
  process.exit(1);
}
const features = String(arg("features", "dba")).split(",").map((f) => f.trim()).filter(Boolean);
const days = arg("days");
const now = Math.floor(Date.now() / 1000);

const payload = {
  id: randomUUID(),
  sub,
  features,
  iat: now,
  exp: days ? now + Number(days) * 86400 : null,
};

const key = createPrivateKey(readFileSync(resolve(keyPath.replace(/^~(?=\/)/, process.env.HOME ?? "~"))));
const body = Buffer.from(JSON.stringify(payload));
const sig = sign(null, body, key);
console.log(`BELT1-${body.toString("base64url")}.${sig.toString("base64url")}`);
