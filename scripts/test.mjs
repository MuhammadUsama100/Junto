import { build } from 'esbuild';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const temp = await mkdtemp(path.join(tmpdir(), 'junto-tests-'));
try {
  const tests = (await readdir('tests')).filter(f => f.endsWith('.test.ts'));
  await build({
    entryPoints: tests.map(f => path.join('tests', f)), outdir: temp,
    outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node20',
    define: { __dirname: JSON.stringify(path.resolve('tests')) }
  });
  // Execute node:test in this process. Sandboxed hosts can suppress the child
  // reporter IPC used by `node --test`, which makes file-only results misleading.
  const require = createRequire(import.meta.url);
  for (const file of tests) require(path.join(temp, file.replace(/\.ts$/, '.cjs')));
} finally { await rm(temp, { recursive: true, force: true }); }
