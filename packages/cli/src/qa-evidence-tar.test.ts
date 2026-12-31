import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { QaEvidencePathSchema, type QaTarEntry } from './qa-evidence.type.ts';
import { parseQaTar, renderQaTar } from './qa-evidence-tar.ts';

const BLOCK_BYTES = 512;
const CHECKSUM_OFFSET = 148;

const newEntry = (path: string, content: string | Uint8Array): QaTarEntry => ({
  path: QaEvidencePathSchema.parse(path),
  content: Buffer.from(content),
});

const ENTRIES = [
  newEntry('logs/api.log', 'listening\n'),
  newEntry('empty.txt', ''),
  newEntry('failures/001/block.png', Buffer.alloc(BLOCK_BYTES, 0xff)),
];

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const writeTar = (content: Uint8Array): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-tar-'));
  tempDirs.push(dir);
  const file = join(dir, 'evidence.tar');
  writeFileSync(file, content);
  return file;
};

const changeHeader = (
  archive: Uint8Array,
  { offset, text }: { readonly offset: number; readonly text: string },
): Buffer => {
  const changed = Buffer.from(archive);
  changed.write(text, offset, 'latin1');
  changed.write(' '.repeat(8), CHECKSUM_OFFSET, 'latin1');
  const sum = changed.subarray(0, BLOCK_BYTES).reduce((total, byte) => total + byte, 0);
  changed.write(`${sum.toString(8).padStart(6, '0')}\0 `, CHECKSUM_OFFSET, 'latin1');
  return changed;
};

describe('renderQaTar', () => {
  it('tar コマンドで展開できる、時刻・権限・所有者が固定のファイルになる', () => {
    const file = writeTar(renderQaTar(ENTRIES));

    const names = execFileSync('tar', ['-tf', file], { encoding: 'utf8' });
    const contents = ENTRIES.map(({ path }) => execFileSync('tar', ['-xOf', file, path]));
    const listing = execFileSync('tar', ['-tvf', file], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
    });

    expect(names.trim().split('\n')).toEqual(ENTRIES.map(({ path }) => path));
    expect(contents).toEqual(ENTRIES.map(({ content }) => content));
    listing
      .trim()
      .split('\n')
      .forEach((line) => {
        expect(line).toMatch(/^-rw-r--r-- .*\b0\b.*\b1980\b/);
      });
  });
});

describe('parseQaTar', () => {
  it('書き出したものから、パスと中身を、書いた順に取り出す', () => {
    const entries = parseQaTar(renderQaTar(ENTRIES))._unsafeUnwrap();

    expect(entries.map(({ path, content }) => ({ path, content: Buffer.from(content) }))).toEqual(
      ENTRIES,
    );
    expect(parseQaTar(renderQaTar([]))._unsafeUnwrap()).toEqual([]);
  });

  it.each<[string, (content: Buffer) => Buffer]>([
    ['空', () => Buffer.alloc(0)],
    ['途中で切れたもの', (content) => content.subarray(0, content.length - BLOCK_BYTES)],
    ['後ろに足したもの', (content) => Buffer.concat([content, Buffer.alloc(BLOCK_BYTES)])],
    ['前に足したもの', (content) => Buffer.concat([Buffer.alloc(BLOCK_BYTES), content])],
    ['2 つつないだもの', (content) => Buffer.concat([content, content])],
  ])('決まった形でないバイト列（%s）は読まない', (_name, change) => {
    const content = Buffer.from(renderQaTar(ENTRIES));

    expect(parseQaTar(change(content))._unsafeUnwrapErr()).toEqual({ code: 'archive_malformed' });
  });

  it.each([
    ['外を指すパス', 0, '../x'],
    ['実行できる権限', 100, '0000755'],
    ['持ち主', 108, '0000001'],
    ['範囲の外まで届く大きさ', 124, '77777777777'],
    ['8 進数でない大きさ', 124, 'zzzzzzzzzzz'],
    ['別の時刻', 136, '00000000001'],
    ['シンボリックリンク', 156, '2'],
    ['ハードリンク', 156, '1'],
    ['長い名前の拡張', 156, 'L'],
    ['パスの前半', 345, 'evil'],
  ])('チェックサムを直してあっても、ヘッダの%sが決まりと違えば読まない', (_name, offset, text) => {
    const changed = changeHeader(renderQaTar(ENTRIES), { offset, text });

    expect(parseQaTar(changed)._unsafeUnwrapErr()).toEqual({ code: 'archive_malformed' });
  });

  it('中身の後ろのすき間に、別のデータを隠したものは読まない', () => {
    const changed = Buffer.from(renderQaTar(ENTRIES));
    changed.writeUInt8(1, BLOCK_BYTES * 2 - 1);

    expect(parseQaTar(changed)._unsafeUnwrapErr()).toEqual({ code: 'archive_malformed' });
  });
});
