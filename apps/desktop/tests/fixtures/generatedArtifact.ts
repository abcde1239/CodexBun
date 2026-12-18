// A local, generated 1x1 PNG fixture. No provider calls or user data.
import { crc32, deflateSync } from "node:zlib";

export function pngChunk(name: string, data: Buffer) {
  const type = Buffer.from(name);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([length, type, data, checksum]);
}

export function fixturePng({
  red = 255,
  width = 1,
  extra = [] as Buffer[],
  raster,
}: {
  red?: number;
  width?: number;
  extra?: Buffer[];
  raster?: Buffer;
} = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    ...extra,
    pngChunk("IDAT", deflateSync(raster ?? Buffer.from([0, red, 0, 0]))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
