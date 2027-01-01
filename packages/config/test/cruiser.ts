import { fork } from 'node:child_process';
import { on, once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';

const presetPath = fileURLToPath(new URL('../presets/dependency-cruiser.cjs', import.meta.url));
const cruiseWorkerPath = fileURLToPath(new URL('./cruise-worker.mjs', import.meta.url));

export const newPresetReloadingConfig = (): string =>
  `delete require.cache[require.resolve(${JSON.stringify(presetPath)})];\nmodule.exports = require(${JSON.stringify(presetPath)});\n`;

const startCruiser = () => {
  const child = fork(cruiseWorkerPath, {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const stopped = Promise.all([
    child.stderr === null ? '' : text(child.stderr),
    once(child, 'exit'),
  ]).then(
    ([errors, [code]]) => `dependency-cruiser のプロセスが終了した (${String(code)})\n${errors}`,
  );
  const replies = on(child, 'message', { close: ['exit'] });
  const readErrors = async (): Promise<string> => {
    const reply = await replies.next();
    return reply.done === true ? stopped : String(reply.value[0]);
  };
  const ready = readErrors();
  return {
    ready,
    cruise: async (root: string, targets: readonly string[]): Promise<string> => {
      expect(targets, '解析する対象が 1 つも無い').not.toEqual([]);
      const outputTo = join(root, 'cruise-output.json');
      const reply = readErrors();
      child.send({ root, targets, outputTo }, () => undefined);
      const errors = await reply;
      expect(existsSync(outputTo), errors).toBe(true);
      return readFileSync(outputTo, 'utf8');
    },
    stop: async (): Promise<void> => {
      if (child.connected) {
        child.disconnect();
      }
      await stopped;
    },
  };
};

export const setUpCruiser = (): ((root: string, targets: readonly string[]) => Promise<string>) => {
  let cruiser: ReturnType<typeof startCruiser>;
  beforeAll(async () => {
    cruiser = startCruiser();
    await cruiser.ready;
  });
  afterAll(() => cruiser.stop());
  return (root, targets) => cruiser.cruise(root, targets);
};
