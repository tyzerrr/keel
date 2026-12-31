import { crc32, inflateRawSync } from 'node:zlib';
import { err, ok, Result } from 'neverthrow';
import {
  type QaZipEntry,
  type QaZipEntryName,
  QaZipEntryNameSchema,
} from './qa-evidence-secret.type.ts';

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const MAX_COMMENT_BYTES = 0xffff;
const ENCRYPTED_FLAG = 1;
const STORED = 0;
const DEFLATED = 8;
const MAX_ENTRIES = 20_000;
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;

const newEntryName = (name: string): QaZipEntryName => QaZipEntryNameSchema.parse(name);

const findEnd = (archive: Buffer): number => {
  const last = archive.length - END_BYTES;
  const first = Math.max(0, last - MAX_COMMENT_BYTES);
  for (let offset = last; offset >= first; offset -= 1) {
    if (
      archive.readUInt32LE(offset) === END_SIGNATURE &&
      offset + END_BYTES + archive.readUInt16LE(offset + 20) === archive.length
    ) {
      return offset;
    }
  }
  return -1;
};

const readCentralEntry = (archive: Buffer, offset: number) => {
  const nameEnd = offset + CENTRAL_BYTES + archive.readUInt16LE(offset + 28);
  return {
    name: newEntryName(archive.toString('utf8', offset + CENTRAL_BYTES, nameEnd)),
    flags: archive.readUInt16LE(offset + 8),
    method: archive.readUInt16LE(offset + 10),
    checksum: archive.readUInt32LE(offset + 16),
    storedBytes: archive.readUInt32LE(offset + 20),
    bytes: archive.readUInt32LE(offset + 24),
    localOffset: archive.readUInt32LE(offset + 42),
    isValid: archive.readUInt32LE(offset) === CENTRAL_SIGNATURE,
    next: nameEnd + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32),
  };
};

const readContent = (
  archive: Buffer,
  entry: ReturnType<typeof readCentralEntry>,
): Buffer | null => {
  const { localOffset, storedBytes, bytes, method, flags } = entry;
  const start =
    localOffset +
    LOCAL_BYTES +
    archive.readUInt16LE(localOffset + 26) +
    archive.readUInt16LE(localOffset + 28);
  const data = archive.subarray(start, start + storedBytes);
  if (
    archive.readUInt32LE(localOffset) !== LOCAL_SIGNATURE ||
    data.length !== storedBytes ||
    (flags & ENCRYPTED_FLAG) !== 0 ||
    (method !== STORED && method !== DEFLATED)
  ) {
    return null;
  }
  const content =
    method === STORED ? data : inflateRawSync(data, { maxOutputLength: Math.max(bytes, 1) });
  return content.length === bytes && crc32(content) === entry.checksum ? content : null;
};

const readEntries = (bytes: Uint8Array): readonly QaZipEntry[] | null => {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEnd(archive);
  const count = end === -1 ? MAX_ENTRIES + 1 : archive.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) {
    return null;
  }
  const entries: QaZipEntry[] = [];
  let offset = archive.readUInt32LE(end + 16);
  let remaining = MAX_INFLATED_BYTES;
  while (entries.length < count) {
    const entry = readCentralEntry(archive, offset);
    remaining -= entry.bytes;
    const content = entry.isValid && remaining >= 0 ? readContent(archive, entry) : null;
    if (content === null) {
      return null;
    }
    entries.push({ name: entry.name, content });
    offset = entry.next;
  }
  return offset === end ? entries : null;
};

const readEntriesSafely = Result.fromThrowable(readEntries, () => 'zip_unreadable' as const);

export const readQaZip = (archive: Uint8Array): Result<readonly QaZipEntry[], 'zip_unreadable'> =>
  readEntriesSafely(archive).andThen((entries) =>
    entries === null ? err('zip_unreadable') : ok(entries),
  );
