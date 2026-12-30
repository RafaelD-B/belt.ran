/** Suporte à diretiva DELIMITER do cliente mysql: divide o script em lotes
 *  executáveis pelo protocolo (que não entende DELIMITER). Sem a diretiva,
 *  o script segue inteiro num lote só (multi-statement do servidor). */
export function splitDelimiterBatches(sql: string): string[] {
  if (!/^\s*DELIMITER\s+\S+/im.test(sql)) return [sql];

  const batches: string[] = [];
  let delimiter = ";";
  let current: string[] = [];

  const flush = () => {
    const text = current.join("\n").trim();
    if (text) batches.push(text);
    current = [];
  };

  for (const line of sql.split("\n")) {
    const directive = line.match(/^\s*DELIMITER\s+(\S+)\s*$/i);
    if (directive) {
      flush();
      delimiter = directive[1];
      continue;
    }
    current.push(line);
    const joined = current.join("\n").trimEnd();
    if (joined.endsWith(delimiter)) {
      current = [joined.slice(0, joined.length - delimiter.length)];
      flush();
    }
  }
  flush();
  return batches.filter((b) => b.trim().length > 0);
}
