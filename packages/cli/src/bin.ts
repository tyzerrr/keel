#!/usr/bin/env node
import { runCli } from './cli.js';
import { ExitCodeSchema } from './runner.type.js';

const result = await runCli(process.argv.slice(2), {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  setExitCode: (code) => {
    process.exitCode = code;
  },
});

result.mapErr((error) => {
  const message = error.cause instanceof Error ? error.cause.message : String(error.cause);
  process.stderr.write(`${message}\n`);
  process.exitCode = ExitCodeSchema.parse(1);
});
