import { crc32, inflateSync } from "node:zlib";

const pngPrefix = "data:image/png;base64,";
const maxPngBytes = 1536 * 1024;
const pngHeader = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const invalidImage = () => new Error("电脑任务图像必须是有效且大小受限的 PNG。");

// Pixel layouts permitted by PNG's IHDR. Each scanline begins with a filter byte.
const layouts: Record<number, { channels: number; depths: number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function decodeFrameUrl(dataUrl: string) {
  if (
    typeof dataUrl !== "string" ||
    dataUrl.length > pngPrefix.length + 4 * Math.ceil(maxPngBytes / 3) ||
    !dataUrl.startsWith(pngPrefix)
  )
    throw invalidImage();
  const encoded = dataUrl.slice(pngPrefix.length);
  const bytes = Buffer.from(encoded, "base64");
  if (
    bytes.length < 57 ||
    bytes.length > maxPngBytes ||
    bytes.toString("base64") !== encoded ||
    !bytes.subarray(0, 16).equals(pngHeader)
  )
    throw invalidImage();
  return bytes;
}

function compressedRaster(bytes: Buffer) {
  const color = bytes[25];
  const data: Buffer[] = [];
  let palette = false;
  let afterData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (
      end > bytes.length ||
      bytes.readUInt32BE(end - 4) !== crc32(bytes.subarray(offset + 4, end - 4))
    )
      throw invalidImage();
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "PLTE") {
      if (
        palette ||
        data.length ||
        color === 0 ||
        color === 4 ||
        !length ||
        length % 3 ||
        length > 3 * (color === 3 ? 2 ** bytes[24] : 256)
      )
        throw invalidImage();
      palette = true;
    } else if (type === "IDAT") {
      if (afterData || (color === 3 && !palette)) throw invalidImage();
      data.push(bytes.subarray(offset + 8, end - 4));
    } else if (type === "IEND") {
      if (!data.length || length || end !== bytes.length) throw invalidImage();
      return Buffer.concat(data);
    } else if (offset !== 8) {
      // A task observation is a single static frame. Reject unknown critical chunks and APNG.
      if (!/^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(type) || ["acTL", "fcTL", "fdAT"].includes(type))
        throw invalidImage();
      afterData = data.length > 0;
    }
    offset = end;
  }
  throw invalidImage();
}

export function validateComputerFrame(dataUrl: string) {
  const bytes = decodeFrameUrl(dataUrl);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const depth = bytes[24];
  const layout = layouts[bytes[25]];
  if (
    !width ||
    !height ||
    width > 1600 ||
    height > 1600 ||
    !layout?.depths.includes(depth) ||
    bytes[26] ||
    bytes[27] ||
    bytes[28] > 1
  )
    throw invalidImage();

  const data = compressedRaster(bytes);
  const passes = bytes[28] ? adam7 : [[0, 0, 1, 1]];
  const rows = passes.map(([x, y, dx, dy]) => {
    const columns = Math.max(0, Math.ceil((width - x) / dx));
    const count = columns ? Math.max(0, Math.ceil((height - y) / dy)) : 0;
    return { count, stride: 1 + Math.ceil((columns * layout.channels * depth) / 8) };
  });
  const expected = rows.reduce((sum, row) => sum + row.count * row.stride, 0);
  // The info overload also exposes compressed bytes consumed on Node and Bun.
  let decoded: { buffer: Buffer; engine: { bytesWritten: number } };
  try {
    decoded = inflateSync(data, {
      maxOutputLength: expected,
      info: true,
    }) as unknown as typeof decoded;
  } catch {
    throw invalidImage();
  }
  if (decoded.buffer.length !== expected || decoded.engine.bytesWritten !== data.length)
    throw invalidImage();
  let offset = 0;
  for (const { count, stride } of rows) {
    for (let row = 0; row < count; row++, offset += stride)
      if (decoded.buffer[offset] > 4) throw invalidImage();
  }
}
