// Fails when the code generated from models/ by the pinned DomainTrail CLI is not what is committed.
// The working tree is left as it was: files are regenerated, compared, and the committed copies restored.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const OUT = 'packages/core/src/generated/domaintrail';
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const snapshot = () => new Map(walk(OUT).map((f) => [relative(OUT, f), readFileSync(f, 'utf8')]));

const before = snapshot();
execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'node_modules/domaintrail/dist/dt.js', 'generate', 'ts'], { stdio: ['ignore', 'ignore', 'inherit'] });
const after = snapshot();

const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
// Restore exactly what was there.
for (const f of after.keys()) if (!before.has(f)) rmSync(join(OUT, f));
for (const [f, text] of before) {
  mkdirSync(dirname(join(OUT, f)), { recursive: true });
  writeFileSync(join(OUT, f), text);
}
if (changed.length) {
  console.error(`generated DomainTrail code is out of date (run npm run dt:generate):\n  ${changed.join('\n  ')}`);
  process.exit(1);
}
console.log(`generated DomainTrail code is up to date (${before.size} files)`);
