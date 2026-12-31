import { describe, expect, it } from 'vitest';
import { readQaZip } from './qa-zip.ts';
import { newQaZip } from './testing/qa-zip.ts';
import type { QaZipFixture } from './testing/qa-zip.type.ts';

const FILES: readonly QaZipFixture[] = [
  { name: 'test.trace', content: '{"type":"before","title":"一覧を開く"}\n' },
  { name: '0-trace.network', content: '{"headers":[]}\n' },
  {
    name: 'screencast/page.png',
    content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]),
    stored: true,
  },
];

describe('readQaZip', () => {
  it('圧縮した中身と、していない中身を、名前と一緒に読む', () => {
    const entries = readQaZip(newQaZip(FILES))._unsafeUnwrap();

    expect(entries.map(({ name }) => name)).toEqual(FILES.map(({ name }) => name));
    expect(entries.map(({ content }) => Buffer.from(content))).toEqual(
      FILES.map(({ content }) => Buffer.from(content)),
    );
  });

  it.each<[string, QaZipFixture]>([
    ['暗号化', { name: 'a', content: 'x', flags: 1 }],
    ['知らない圧縮', { name: 'a', content: 'x', method: 12 }],
    ['申告より大きい中身', { name: 'a', content: 'x'.repeat(5000), declaredBytes: 10 }],
    ['申告より小さい中身', { name: 'a', content: 'x', declaredBytes: 10 }],
    ['大きすぎる申告', { name: 'a', content: 'x', declaredBytes: 0x3000_0000 }],
    ['ZIP64', { name: 'a', content: 'x', declaredBytes: 0xffff_ffff }],
    ['中身と合わない CRC', { name: 'a', content: 'x', checksum: 1 }],
  ])('%s は読まない', (_name, file) => {
    expect(readQaZip(newQaZip([file]))._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('個数の欄を減らして一部のファイルを隠した zip は読まない', () => {
    const zip = newQaZip(FILES);
    zip.writeUInt16LE(FILES.length - 1, zip.length - 12);

    expect(readQaZip(zip)._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('同じ中身を何度も指して、展開後の合計を膨らませた zip は読まない', () => {
    const zip = newQaZip([{ name: 'a', content: Buffer.alloc(16 * 1024 * 1024) }]);
    const start = zip.readUInt32LE(zip.length - 6);
    const newRepeated = (count: number): Buffer => {
      const end = Buffer.from(zip.subarray(-22));
      end.writeUInt16LE(count, 10);
      return Buffer.concat([
        zip.subarray(0, start),
        ...Array.from({ length: count }, () => zip.subarray(start, -22)),
        end,
      ]);
    };

    expect(readQaZip(newRepeated(2))._unsafeUnwrap()).toHaveLength(2);
    expect(readQaZip(newRepeated(17))._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('途中で切れたもの、zip でないものは読まない', () => {
    const zip = newQaZip(FILES);

    [Buffer.alloc(0), Buffer.from('PK'), zip.subarray(0, -1), zip.subarray(10)].forEach(
      (broken) => {
        expect(readQaZip(broken)._unsafeUnwrapErr()).toBe('zip_unreadable');
      },
    );
  });
});
