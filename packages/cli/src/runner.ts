import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly skipped?: boolean;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function resolveBin(cwd: string, binName: string): string {
  const candidates = [
    join(cwd, 'node_modules', '.bin', binName),
    join(cliRoot, 'node_modules', '.bin', binName),
    join(cliRoot, '..', '..', 'node_modules', '.bin', binName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return binName;
}

export async function runExec(params: {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}): Promise<CheckResult> {
  const startedAt = Date.now();
  return new Promise((resolvePromise) => {
    const child = spawn(params.command, [...params.args], {
      cwd: params.cwd,
      env: { ...process.env, FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      resolvePromise({
        name: params.name,
        ok: false,
        durationMs: Date.now() - startedAt,
        exitCode: 127,
        stdout: stdout.trim(),
        stderr: `${stderr}\n${err.message}`.trim(),
      });
    });

    child.on('close', (code) => {
      const exitCode = code ?? 1;
      resolvePromise({
        name: params.name,
        ok: exitCode === 0,
        durationMs: Date.now() - startedAt,
        exitCode,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}
