import { crc32 } from 'node:zlib';

// ZIP32, stored without compression. Fixed DOS date (1980-01-01), no extras or comments.
export function storeZip(files) {
  const local = [], central = [];
  let offset = 0;
  if (files.size >= 0xffff) throw new Error('Too many ZIP32 entries');
  const entries = Array.from(files, ([name, data]) => [Buffer.from(name), data]);
  entries.sort(([a], [b]) => Buffer.compare(a, b));
  for (const [name, data] of entries) {
    if (name.length > 65535 || data.length >= 0xffffffff || offset >= 0xffffffff) throw new Error('ZIP32 limit exceeded');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); // UTF-8
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  if (offset + directory.length + 22 >= 0xffffffff) throw new Error('ZIP32 limit exceeded');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
