#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cli, define } from 'gunshi';
import { extractFeatureMap } from './featuremap.js';
import { runLint } from './lint.js';
import { runVerify } from './verify.js';
import type { CheckResult } from './runner.js';

function printHumanReport(title: string, ok: boolean, checks: readonly CheckResult[]): void {
  console.log(`[keel ${title}] ${ok ? 'PASS' : 'FAIL'}`);
  for (const check of checks) {
    const status = check.ok ? 'PASS' : 'FAIL';
    console.log(`  - ${check.name}: ${status} (${check.durationMs}ms)`);
    if (!check.ok) {
      if (check.stdout) console.log(check.stdout);
      if (check.stderr) console.error(check.stderr);
    }
  }
}

const lintCommand = define({
  name: 'lint',
  description: 'Run Biome, oxlint, ESLint (@keel), dependency-cruiser, and ls-lint',
  args: {
    fix: { type: 'boolean', default: false, description: 'Auto-fix formatting where supported' },
    json: { type: 'boolean', default: false, description: 'Output machine-readable JSON' },
    cwd: { type: 'string', default: '', description: 'Target project directory' },
  },
  async run(ctx) {
    const cwd = resolve(ctx.values.cwd || process.cwd());
    const report = await runLint({ cwd, fix: ctx.values.fix });
    if (ctx.values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport('lint', report.ok, report.checks);
    }
    process.exitCode = report.ok ? 0 : 1;
  },
});

const verifyCommand = define({
  name: 'verify',
  description: 'Run typecheck, keel lint, unit/API tests, and OpenAPI validation',
  args: {
    json: { type: 'boolean', default: false, description: 'Output machine-readable JSON' },
    cwd: { type: 'string', default: '', description: 'Target project directory' },
  },
  async run(ctx) {
    const cwd = resolve(ctx.values.cwd || process.cwd());
    const report = await runVerify({ cwd });
    if (ctx.values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport('verify', report.ok, report.checks);
    }
    process.exitCode = report.ok ? 0 : 1;
  },
});

const featuremapCommand = define({
  name: 'featuremap',
  description: 'Statically extract Feature Map JSON from routes, @keel/ui testIds, and Hono OpenAPI',
  args: {
    json: { type: 'boolean', default: true, description: 'Output JSON (default true)' },
    out: { type: 'string', default: '', description: 'Write Feature Map JSON to file path' },
    cwd: { type: 'string', default: '', description: 'Target project directory' },
  },
  run(ctx) {
    const cwd = resolve(ctx.values.cwd || process.cwd());
    const map = extractFeatureMap(cwd);
    const serialized = JSON.stringify(map, null, 2);
    if (ctx.values.out) {
      writeFileSync(resolve(cwd, ctx.values.out), `${serialized}\n`, 'utf8');
    }
    console.log(serialized);
  },
});

const mainCommand = define({
  name: 'keel',
  description: 'Deterministic CLI for B2B autonomous AI development guardrails',
  run() {
    console.log('Usage: keel <lint|verify|featuremap> [options]');
  },
});

const subCommands = new Map();
subCommands.set('lint', lintCommand);
subCommands.set('verify', verifyCommand);
subCommands.set('featuremap', featuremapCommand);

await cli(process.argv.slice(2), mainCommand, {
  name: 'keel',
  version: '0.1.0',
  subCommands,
  renderHeader: null,
});
