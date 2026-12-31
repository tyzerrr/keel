import { err, ok, type Result } from 'neverthrow';
import { type QaEvidenceIssue, QaEvidencePathSchema, type QaTarEntry } from './qa-evidence.type.ts';

const BLOCK_BYTES = 512;
const TRAILER = Buffer.alloc(BLOCK_BYTES * 2);
const PATH_BYTES = 100;
const SIZE_OFFSET = 124;
const SIZE_DIGITS = 11;
const FIXED_MODIFIED_AT = Date.UTC(1980, 0, 1) / 1000;
const NUL = '\0';

const renderOctal = (value: number, digits: number): string =>
  `${value.toString(8).padStart(digits, '0')}${NUL}`;

const renderHeader = ({
  path,
  bytes,
}: {
  readonly path: string;
  readonly bytes: number;
}): Buffer => {
  const beforeChecksum = [
    path.padEnd(PATH_BYTES, NUL),
    renderOctal(0o644, 7),
    renderOctal(0, 7),
    renderOctal(0, 7),
    renderOctal(bytes, SIZE_DIGITS),
    renderOctal(FIXED_MODIFIED_AT, SIZE_DIGITS),
  ].join('');
  const afterChecksum = [
    '0',
    ''.padEnd(PATH_BYTES, NUL),
    `ustar${NUL}00`,
    ''.padEnd(64, NUL),
    renderOctal(0, 7),
    renderOctal(0, 7),
  ].join('');
  const renderWith = (checksum: string): Buffer =>
    Buffer.from(`${beforeChecksum}${checksum}${afterChecksum}`.padEnd(BLOCK_BYTES, NUL), 'latin1');
  const sum = renderWith(''.padEnd(8, ' ')).reduce((total, byte) => total + byte, 0);
  return renderWith(`${renderOctal(sum, 6)} `);
};

const measurePadding = (bytes: number): number =>
  (BLOCK_BYTES - (bytes % BLOCK_BYTES)) % BLOCK_BYTES;

export const renderQaTar = (entries: readonly QaTarEntry[]): Uint8Array =>
  Buffer.concat([
    ...entries.flatMap(({ path, content }) => [
      renderHeader({ path, bytes: content.length }),
      content,
      Buffer.alloc(measurePadding(content.length)),
    ]),
    TRAILER,
  ]);

const readEntry = (archive: Buffer, offset: number): QaTarEntry | null => {
  const header = archive.subarray(offset, offset + BLOCK_BYTES);
  const [name = ''] = header.toString('latin1', 0, PATH_BYTES).split(NUL, 1);
  const path = QaEvidencePathSchema.safeParse(name);
  const size = header.toString('latin1', SIZE_OFFSET, SIZE_OFFSET + SIZE_DIGITS);
  if (!path.success || !/^[0-7]{11}$/.test(size)) {
    return null;
  }
  const bytes = Number.parseInt(size, 8);
  const start = offset + BLOCK_BYTES;
  const end = start + bytes + measurePadding(bytes);
  return end + TRAILER.length <= archive.length &&
    header.equals(renderHeader({ path: path.data, bytes })) &&
    archive.subarray(start + bytes, end).every((byte) => byte === 0)
    ? { path: path.data, content: archive.subarray(start, start + bytes) }
    : null;
};

export const parseQaTar = (bytes: Uint8Array): Result<readonly QaTarEntry[], QaEvidenceIssue> => {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: QaTarEntry[] = [];
  let offset = 0;
  while (!archive.subarray(offset).equals(TRAILER)) {
    const entry = readEntry(archive, offset);
    if (entry === null) {
      return err({ code: 'archive_malformed' });
    }
    entries.push(entry);
    offset += BLOCK_BYTES + entry.content.length + measurePadding(entry.content.length);
  }
  return ok(entries);
};
