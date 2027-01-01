import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { newPresetReloadingConfig, setUpCruiser } from './cruiser.ts';

const CruiseOutputSchema = z.object({ modules: z.array(z.object({ source: z.string() })) });

const cruise = setUpCruiser();

const newRoot = (file: string): string => {
  const root = mkdtempSync(join(tmpdir(), 'keel-cruiser-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, 'apps'));
  writeFileSync(join(root, '.dependency-cruiser.cjs'), newPresetReloadingConfig());
  writeFileSync(join(root, 'package.json'), '{"name":"fixture"}\n');
  writeFileSync(join(root, 'apps', file), 'export const value = 1;\n');
  return root;
};

const listSources = (output: string): readonly string[] =>
  CruiseOutputSchema.parse(JSON.parse(output)).modules.map(({ source }) => source);

describe('ファイルごとに 1 つにまとめた dependency-cruiser のプロセス', () => {
  it('前の依頼の返事を待たずに次を頼んでも、それぞれが自分のルートの結果を受け取る', async () => {
    const outputs = await Promise.all([
      cruise(newRoot('first.ts'), ['apps']),
      cruise(newRoot('second.ts'), ['apps']),
    ]);

    expect(outputs.map(listSources)).toEqual([['apps/first.ts'], ['apps/second.ts']]);
  });

  it('存在しないルートの依頼だけを、原因つきで失敗させる', async () => {
    const missingRoot = join(newRoot('unused.ts'), 'missing');

    await expect(cruise(missingRoot, ['apps'])).rejects.toThrow(
      `見本のルートが無い: ${missingRoot}`,
    );
    expect(listSources(await cruise(newRoot('next.ts'), ['apps']))).toEqual(['apps/next.ts']);
  });

  it('解析する対象が空の依頼だけを、原因つきで失敗させる', async () => {
    await expect(cruise(newRoot('unused.ts'), [])).rejects.toThrow('解析する対象が 1 つも無い');
    expect(listSources(await cruise(newRoot('next.ts'), ['apps']))).toEqual(['apps/next.ts']);
  });
});
