import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const temp = await mkdtemp(path.join(tmpdir(), 'junto-demo-build-'));
try {
  const entry = path.join(temp, 'create-example.cjs');
  await build({ entryPoints: ['scripts/create-example.ts'], outfile: entry, bundle: true, platform: 'node', format: 'cjs',
    target: 'node20', define: { __dirname: JSON.stringify(path.resolve('scripts')) } });
  const result = await promisify(execFile)(process.execPath, [entry, ...process.argv.slice(2)]);
  console.log(result.stdout.trim());
} finally { await rm(temp, { recursive: true, force: true }); }
