import { crc32, deflateRawSync } from 'node:zlib';
import type { QaZipFixture } from './qa-zip.type.ts';

const DESCRIPTOR_FLAG = 8;

export const newQaZip = (files: readonly QaZipFixture[]): Buffer => {
  const parts = files.map((file) => {
    const content = Buffer.from(file.content);
    const data = Buffer.concat([
      file.stored === true ? content : deflateRawSync(content),
      Buffer.from(file.trailing ?? ''),
    ]);
    const name = Buffer.from(file.name);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(file.flags ?? 0x800, 2);
    fields.writeUInt16LE(file.method ?? (file.stored === true ? 0 : 8), 4);
    fields.writeUInt32LE(file.checksum ?? crc32(content), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(file.declaredBytes ?? content.length, 18);
    fields.writeUInt16LE(name.length, 22);
    const sizes = Buffer.from(fields.subarray(10, 22));
    const hasDescriptor = (fields.readUInt16LE(2) & DESCRIPTOR_FLAG) !== 0;
    const localFields = Buffer.from(fields);
    localFields.fill(0, 10, hasDescriptor ? 22 : 10);
    return {
      name,
      fields,
      local: Buffer.concat([
        Buffer.from('PK\x03\x04'),
        localFields,
        name,
        data,
        ...(hasDescriptor ? [Buffer.from('PK\x07\x08'), sizes] : []),
      ]),
    };
  });
  let localOffset = 0;
  const central = parts.map(({ name, fields, local }) => {
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(localOffset, 10);
    localOffset += local.length;
    return Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, name]);
  });
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...parts.map(({ local }) => local), ...central, end]);
};
