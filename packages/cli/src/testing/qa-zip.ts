import { crc32, deflateRawSync } from 'node:zlib';
import type { QaZipFixture } from './qa-zip.type.ts';

export const newQaZip = (files: readonly QaZipFixture[]): Buffer => {
  const parts = files.map((file) => {
    const content = Buffer.from(file.content);
    const data = file.stored === true ? content : deflateRawSync(content);
    const name = Buffer.from(file.name);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(file.flags ?? 0x800, 2);
    fields.writeUInt16LE(file.method ?? (file.stored === true ? 0 : 8), 4);
    fields.writeUInt32LE(file.checksum ?? crc32(content), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(file.declaredBytes ?? content.length, 18);
    fields.writeUInt16LE(name.length, 22);
    return { name, fields, local: Buffer.concat([Buffer.from('PK\x03\x04'), fields, name, data]) };
  });
  const central = parts.map(({ name, fields }, index) => {
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(
      parts.slice(0, index).reduce((total, { local }) => total + local.length, 0),
      10,
    );
    return Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, name]);
  });
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(
    parts.reduce((total, { local }) => total + local.length, 0),
    16,
  );
  return Buffer.concat([...parts.map(({ local }) => local), ...central, end]);
};
