import { on } from 'node:events';
import { existsSync } from 'node:fs';
import runDepcruise from '../node_modules/dependency-cruiser/src/cli/index.mjs';

const requests = on(process, 'message', { close: ['disconnect'] });
process.send('');

for await (const [{ root, targets, outputTo }] of requests) {
  const errors = [];
  if (existsSync(root)) {
    process.chdir(root);
    await runDepcruise(
      targets,
      { config: '.dependency-cruiser.cjs', outputType: 'json', outputTo },
      { stderr: { write: (text) => errors.push(text) } },
    );
  } else {
    errors.push(`見本のルートが無い: ${root}\n`);
  }
  process.send(errors.join(''));
}
