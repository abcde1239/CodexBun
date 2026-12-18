export const maxPetSpriteBytes = 20 * 1024 * 1024;
export type SpriteVersion = 1 | 2;

const sheetWidth = 1536;
const sheetHeights = { 1: 1872, 2: 2288 };

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngDimensions(bytes: Buffer) {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(pngSignature) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("latin1", 12, 16) !== "IHDR"
  )
    return;
  let hasData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const tag = bytes.toString("latin1", offset + 4, offset + 8);
    offset += size + 12;
    if (offset > bytes.length) return;
    if (tag === "acTL" || tag === "fcTL" || tag === "fdAT") return;
    if (tag === "IDAT" && size > 0) hasData = true;
    if (tag === "IEND" && size === 0 && offset === bytes.length && hasData)
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
}

function webpDimensions(bytes: Buffer) {
  if (
    bytes.length < 20 ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.toString("latin1", 8, 12) !== "WEBP" ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  )
    return;
  let canvas: { width: number; height: number } | undefined;
  let image: typeof canvas;
  let offset = 12;
  for (; offset + 8 <= bytes.length;) {
    const tag = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) return;
    if (tag === "VP8X") {
      if (canvas || size !== 10 || (bytes[start] & 2) !== 0) return;
      canvas = {
        width: bytes.readUIntLE(start + 4, 3) + 1,
        height: bytes.readUIntLE(start + 7, 3) + 1,
      };
    }
    if (tag === "VP8L" && size > 5 && bytes[start] === 47) {
      const bits = bytes.readUInt32LE(start + 1);
      if (image || bits >>> 29 !== 0) return;
      image = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (
      tag === "VP8 " &&
      size > 10 &&
      bytes[start + 3] === 0x9d &&
      bytes[start + 4] === 1 &&
      bytes[start + 5] === 0x2a
    ) {
      if (image || (bytes[start] & 1) !== 0) return;
      image = {
        width: bytes.readUInt16LE(start + 6) & 0x3fff,
        height: bytes.readUInt16LE(start + 8) & 0x3fff,
      };
    }
    if (tag === "ANIM" || tag === "ANMF") return;
  }
  if (
    offset === bytes.length &&
    image &&
    (!canvas || (canvas.width === image.width && canvas.height === image.height))
  )
    return image;
}

export function spriteMime(
  bytes: Buffer,
  version?: SpriteVersion,
): "image/png" | "image/webp" | undefined {
  const png = pngDimensions(bytes);
  const sprite = png ?? webpDimensions(bytes);
  if (
    sprite?.width === sheetWidth &&
    (version === undefined
      ? sprite.height === sheetHeights[1] || sprite.height === sheetHeights[2]
      : sprite.height === sheetHeights[version])
  )
    return png ? "image/png" : "image/webp";
}
