// Fingerprints: a candidate with everything it imports, and the benchmark itself.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The file and every file it reaches through relative imports. */
export function sourceFiles(path, seen = new Set()) {
  if (seen.has(path) || !existsSync(path)) return seen;
  seen.add(path);
  const src = readFileSync(path, 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) sourceFiles(resolve(dirname(path), m[1]), seen);
  return seen;
}
export function hashFiles(paths) {
  const h = createHash('sha256');
  for (const p of paths) h.update(readFileSync(p));
  return h.digest('hex').slice(0, 12);
}
export const candidateHash = (path) => hashFiles([...sourceFiles(path)].sort());
export const benchHash = () => hashFiles([...readdirSync(HERE).filter((f) => f.endsWith('.js')).map((f) => resolve(HERE, f)), ...readdirSync(resolve(HERE, 'baselines')).map((f) => resolve(HERE, 'baselines', f))].sort());
