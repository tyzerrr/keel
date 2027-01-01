import { crc32, inflateRawSync } from 'node:zlib';
import { err, ok, Result } from 'neverthrow';
import {
  QaInflatedSchema,
  type QaZipEntry,
  type QaZipEntryName,
  QaZipEntryNameSchema,
} from './qa-zip.type.ts';

const END_SIGNATURE = Buffer.from('PK\x05\x06\0\0\0\0', 'latin1');
const CENTRAL_SIGNATURE = Buffer.from('PK\x01\x02', 'latin1');
const LOCAL_SIGNATURE = Buffer.from('PK\x03\x04', 'latin1');
const DESCRIPTOR_SIGNATURE = Buffer.from('PK\x07\x08', 'latin1');
const TIMESTAMP_EXTRA = Buffer.from('UT\x05\0', 'latin1');
const TIMESTAMP_EXTRA_BYTES = 9;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const ENCRYPTED_FLAG = 1;
const DESCRIPTOR_FLAG = 8;
const STORED = 0;
const DEFLATED = 8;
const MAX_ENTRIES = 20_000;
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;

const newEntryName = (name: string): QaZipEntryName => QaZipEntryNameSchema.parse(name);

const readCentralDirectory = (archive: Buffer) => {
  const end = archive.length - END_BYTES;
  const count = archive.readUInt16LE(end + 10);
  const start = archive.readUInt32LE(end + 16);
  const isValid =
    archive.subarray(end, end + END_SIGNATURE.length).equals(END_SIGNATURE) &&
    archive.readUInt16LE(end + 8) === count &&
    archive.readUInt32LE(end + 12) === end - start &&
    archive.readUInt16LE(end + 20) === 0 &&
    count <= MAX_ENTRIES;
  return isValid ? { start, end, count } : null;
};

const isKnownExtra = (extra: Buffer): boolean =>
  extra.length === 0 ||
  (extra.length === TIMESTAMP_EXTRA_BYTES &&
    extra.subarray(0, TIMESTAMP_EXTRA.length).equals(TIMESTAMP_EXTRA));

const readCentralEntry = (archive: Buffer, offset: number) => {
  const header = archive.subarray(offset, offset + CENTRAL_BYTES);
  const flags = header.readUInt16LE(8);
  const nameEnd = offset + CENTRAL_BYTES + header.readUInt16LE(28);
  const next = nameEnd + header.readUInt16LE(30);
  const name = archive.subarray(offset + CENTRAL_BYTES, nameEnd);
  const sizes = header.subarray(16, 28);
  const hasDescriptor = (flags & DESCRIPTOR_FLAG) !== 0;
  return {
    name: newEntryName(name.toString('utf8')),
    method: header.readUInt16LE(10),
    checksum: header.readUInt32LE(16),
    storedBytes: header.readUInt32LE(20),
    bytes: header.readUInt32LE(24),
    start: header.readUInt32LE(42),
    localHeader: Buffer.concat([
      LOCAL_SIGNATURE,
      header.subarray(6, 16),
      hasDescriptor ? Buffer.alloc(sizes.length) : sizes,
      header.subarray(28, 30),
      Buffer.alloc(2),
      name,
    ]),
    descriptor: hasDescriptor ? Buffer.concat([DESCRIPTOR_SIGNATURE, sizes]) : Buffer.alloc(0),
    isValid:
      header.subarray(0, CENTRAL_SIGNATURE.length).equals(CENTRAL_SIGNATURE) &&
      (flags & ENCRYPTED_FLAG) === 0 &&
      header.readUInt16LE(32) === 0 &&
      isKnownExtra(archive.subarray(nameEnd, next)),
    next,
  };
};

const inflate = (data: Buffer, method: number, bytes: number): Uint8Array | null => {
  if (method === STORED) {
    return data;
  }
  if (method !== DEFLATED) {
    return null;
  }
  const inflated = QaInflatedSchema.safeParse(
    inflateRawSync(data, { maxOutputLength: Math.max(bytes, 1), info: true }),
  );
  return inflated.success && inflated.data.engine.bytesWritten === data.length
    ? inflated.data.buffer
    : null;
};

const readLocalEntry = (archive: Buffer, entry: ReturnType<typeof readCentralEntry>) => {
  const { start, localHeader, descriptor, storedBytes, bytes, checksum, method } = entry;
  const dataStart = start + localHeader.length;
  const dataEnd = dataStart + storedBytes;
  const end = dataEnd + descriptor.length;
  if (
    !archive.subarray(start, dataStart).equals(localHeader) ||
    !archive.subarray(dataEnd, end).equals(descriptor)
  ) {
    return null;
  }
  const content = inflate(archive.subarray(dataStart, dataEnd), method, bytes);
  return content !== null && content.length === bytes && crc32(content) === checksum
    ? { content, end }
    : null;
};

const isTiled = (
  records: readonly { readonly start: number; readonly end: number }[],
  centralStart: number,
): boolean =>
  records.reduce((position, { start, end }) => (position === start ? end : -1), 0) === centralStart;

const readEntries = (bytes: Uint8Array): readonly QaZipEntry[] | null => {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = readCentralDirectory(archive);
  if (directory === null) {
    return null;
  }
  const entries: QaZipEntry[] = [];
  const records: { readonly start: number; readonly end: number }[] = [];
  let offset = directory.start;
  let remaining = MAX_INFLATED_BYTES;
  while (entries.length < directory.count) {
    const entry = readCentralEntry(archive, offset);
    remaining -= entry.bytes;
    const local = entry.isValid && remaining >= 0 ? readLocalEntry(archive, entry) : null;
    if (local === null) {
      return null;
    }
    entries.push({ name: entry.name, content: local.content });
    records.push({ start: entry.start, end: local.end });
    offset = entry.next;
  }
  return offset === directory.end && isTiled(records, directory.start) ? entries : null;
};

const readEntriesSafely = Result.fromThrowable(readEntries, () => 'zip_unreadable' as const);

export const readQaZip = (archive: Uint8Array): Result<readonly QaZipEntry[], 'zip_unreadable'> =>
  readEntriesSafely(archive).andThen((entries) =>
    entries === null ? err('zip_unreadable') : ok(entries),
  );
