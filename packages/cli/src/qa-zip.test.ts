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

const PLAIN: QaZipFixture = { name: 'a', content: 'x'.repeat(100) };

const DESCRIPTOR_FLAGS = 0x808;

const readCentralOffset = (zip: Buffer): number => zip.readUInt32LE(zip.length - 6);

const HIDDEN = ((zip: Buffer): Buffer => zip.subarray(0, readCentralOffset(zip)))(
  newQaZip([{ name: 'hidden', content: 'hidden' }]),
);

const insertAt = (zip: Buffer, at: number, bytes: Buffer): Buffer => {
  const inserted = Buffer.concat([zip.subarray(0, at), bytes, zip.subarray(at)]);
  inserted.writeUInt32LE(readCentralOffset(zip) + bytes.length, inserted.length - 6);
  return inserted;
};

const withEndField = (offset: number, value: number, tail = Buffer.alloc(0)): Buffer => {
  const zip = newQaZip([PLAIN]);
  zip.writeUInt16LE(value, zip.length - 22 + offset);
  return Buffer.concat([zip, tail]);
};

const withLocalBytes = (offset: number, bytes: string): Buffer => {
  const zip = newQaZip([PLAIN]);
  zip.write(bytes, offset, 'latin1');
  return zip;
};

const withCentralBytes = (offset: number, bytes: string): Buffer => {
  const zip = newQaZip([PLAIN]);
  zip.write(bytes, readCentralOffset(zip) + offset, 'latin1');
  return zip;
};

const withDescriptorByte = (offset: number): Buffer => {
  const zip = newQaZip([{ ...PLAIN, flags: DESCRIPTOR_FLAGS }]);
  const position = readCentralOffset(zip) - 16 + offset;
  zip.writeUInt8(zip.readUInt8(position) ^ 1, position);
  return zip;
};

const withCentralExtra = (hex: string, lengthField = 30): Buffer => {
  const zip = newQaZip([PLAIN]);
  const extra = Buffer.from(hex, 'hex');
  const start = readCentralOffset(zip);
  zip.writeUInt16LE(extra.length, start + lengthField);
  zip.writeUInt32LE(zip.length - 22 - start + extra.length, zip.length - 10);
  return Buffer.concat([zip.subarray(0, -22), extra, zip.subarray(-22)]);
};

const newFiles = (count: number): readonly QaZipFixture[] =>
  Array.from({ length: count }, (_, index) => ({ name: `f${index}`, content: '', stored: true }));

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

  it.each([
    ['1 バイト', '\0'],
    ['1 行', 'authorization: Bearer 0123456789abcdef\n'],
    ['1 MiB', 'x'.repeat(1_048_576)],
  ])(
    '圧縮したデータの後ろに余分な %s がある zip は、大きさの欄が合っていても読まない',
    (_name, trailing) => {
      [0x800, DESCRIPTOR_FLAGS].forEach((flags) => {
        const file = { ...PLAIN, flags };

        expect(readQaZip(newQaZip([file]))._unsafeUnwrap()).toHaveLength(1);
        expect(readQaZip(newQaZip([{ ...file, trailing }]))._unsafeUnwrapErr()).toBe(
          'zip_unreadable',
        );
      });
    },
  );

  it('個数の欄を減らして一部のファイルを隠した zip は読まない', () => {
    const zip = newQaZip(FILES);
    zip.writeUInt16LE(FILES.length - 1, zip.length - 12);

    expect(readQaZip(zip)._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it('同じ中身を何度も指して、展開後の合計を膨らませた zip は読まない', () => {
    const zip = newQaZip([{ name: 'a', content: 'x' }]);
    const start = readCentralOffset(zip);
    const end = Buffer.from(zip.subarray(-22));
    end.writeUInt16LE(2, 8);
    end.writeUInt16LE(2, 10);
    end.writeUInt32LE((zip.length - 22 - start) * 2, 12);

    expect(
      readQaZip(
        Buffer.concat([zip.subarray(0, -22), zip.subarray(start, -22), end]),
      )._unsafeUnwrapErr(),
    ).toBe('zip_unreadable');
  });

  it('展開後の合計が 256 MiB までの zip は読み、1 バイトでも超えたら読まない', () => {
    const content = Buffer.alloc(64 * 1024 * 1024);
    const files: readonly QaZipFixture[] = [
      { name: 'a', content, stored: true },
      { name: 'b', content, stored: true },
      { name: 'c', content, stored: true },
      { name: 'd', content },
    ];

    expect(readQaZip(newQaZip(files))._unsafeUnwrap()).toHaveLength(4);
    expect(readQaZip(newQaZip([{ name: 'e', content: 'x' }, ...files]))._unsafeUnwrapErr()).toBe(
      'zip_unreadable',
    );
  });

  it('ファイルが 20,000 個までの zip は読み、超えたら読まない', () => {
    expect(readQaZip(newQaZip(newFiles(20_000)))._unsafeUnwrap()).toHaveLength(20_000);
    expect(readQaZip(newQaZip(newFiles(20_001)))._unsafeUnwrapErr()).toBe('zip_unreadable');
  });

  it.each([
    ['圧縮あり', false],
    ['圧縮なし', true],
  ])('中身の後ろに CRC と大きさを書く形（%s）も読む', (_name, stored) => {
    const files = FILES.map((file) => ({ ...file, stored, flags: DESCRIPTOR_FLAGS }));

    expect(
      readQaZip(newQaZip(files))
        ._unsafeUnwrap()
        .map(({ content }) => Buffer.from(content)),
    ).toEqual(FILES.map(({ content }) => Buffer.from(content)));
  });

  it('圧縮した空のファイルも読む', () => {
    const [entry] = readQaZip(newQaZip([{ name: 'a', content: '' }]))._unsafeUnwrap();

    expect(entry?.content).toHaveLength(0);
  });

  it('中央の一覧に更新時刻の拡張欄がある zip も読む', () => {
    expect(readQaZip(withCentralExtra('55540500034a2b1c5e'))._unsafeUnwrap()).toHaveLength(1);
  });

  it('中身に、末尾の記録と同じ形のバイト列があっても読む', () => {
    const content = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]);

    expect(
      readQaZip(newQaZip([{ name: 'a', content, stored: true }]))
        ._unsafeUnwrap()
        .map((entry) => Buffer.from(entry.content)),
    ).toEqual([content]);
  });

  it.each<[string, () => Buffer]>([
    [
      '最後のファイルと中央の一覧の間に、一覧に無い記録を挟んだ',
      () => insertAt(newQaZip(FILES), readCentralOffset(newQaZip(FILES)), HIDDEN),
    ],
    [
      '先頭に、一覧に無い記録を足した',
      () => {
        const zip = insertAt(newQaZip([PLAIN]), 0, HIDDEN);
        zip.writeUInt32LE(HIDDEN.length, readCentralOffset(zip) + 42);
        return zip;
      },
    ],
    ['末尾のコメント欄に文章を入れた', () => withEndField(20, 6, Buffer.from('hidden'))],
    ['末尾にコメントの長さだけを書いた', () => withEndField(20, 6)],
    ['末尾の記録の署名が違う', () => withEndField(0, 0)],
    ['disk 番号が 0 でない', () => withEndField(4, 3)],
    ['中央の一覧の disk 番号が 0 でない', () => withEndField(6, 2)],
    ['この disk の個数が違う', () => withEndField(8, 9)],
    ['中央の一覧の大きさが違う', () => withEndField(12, 1)],
    ['ローカルの署名が違う', () => withLocalBytes(0, 'XX')],
    ['ローカルの flags が違う', () => withLocalBytes(6, '\0\0')],
    ['ローカルの圧縮方法が違う', () => withLocalBytes(8, '\0\0')],
    ['ローカルの大きさが違う', () => withLocalBytes(18, '\x01')],
    ['ローカルの名前が違う', () => withLocalBytes(30, 'z')],
    ['ローカルの拡張欄がある', () => withLocalBytes(28, '\x01')],
    ['中身の後ろの署名が違う', () => withDescriptorByte(0)],
    ['中身の後ろの CRC が違う', () => withDescriptorByte(4)],
    ['中身の後ろの大きさが違う', () => withDescriptorByte(12)],
    ['中央の一覧の拡張欄が、更新時刻でない', () => withCentralExtra('feca0500034a2b1c5e')],
    ['中央の一覧の拡張欄が、更新時刻より長い', () => withCentralExtra('55540500034a2b1c5e00')],
    ['中央の一覧の 1 件にコメントがある', () => withCentralExtra('55540500034a2b1c5e', 32)],
    ['中央の一覧の 1 件にコメントの長さだけを書いた', () => withCentralBytes(32, '\x01')],
    ['中央の一覧の署名が違う', () => withCentralBytes(0, 'XX')],
    [
      '中央の一覧の後ろに、余りのバイト列がある',
      () => {
        const zip = withEndField(
          12,
          newQaZip([PLAIN]).length - 22 - readCentralOffset(newQaZip([PLAIN])) + 4,
        );
        return Buffer.concat([zip.subarray(0, -22), Buffer.from('rest'), zip.subarray(-22)]);
      },
    ],
  ])('%s zip は読まない', (_name, newBroken) => {
    expect(readQaZip(newBroken())._unsafeUnwrapErr()).toBe('zip_unreadable');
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
