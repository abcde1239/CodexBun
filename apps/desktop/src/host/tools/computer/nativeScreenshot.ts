import { crc32, deflateSync, inflateSync } from "node:zlib";
import { DesktopToolError } from "../../platform/toolContract.ts";

const signature = Buffer.from("89504e470d0a1a0a", "hex");
const prefix = "data:image/png;base64,";
const maxBytes = 1536 * 1024;
const glyphs = [
  "75757",
  "26227",
  "71747",
  "71717",
  "55711",
  "74717",
  "74757",
  "71111",
  "75757",
  "75717",
];
type Mark = { index: number; x: number; y: number; width: number; height: number };

function pngChunk(name: string, bytes: Buffer) {
  const chunk = Buffer.allocUnsafe(12 + bytes.length);
  chunk.writeUInt32BE(bytes.length, 0);
  chunk.write(name, 4);
  bytes.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + bytes.length)), 8 + bytes.length);
  return chunk;
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const [left, up, upperLeft] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return left <= up && left <= upperLeft ? a : up <= upperLeft ? b : c;
}

function decode(png: Buffer, width: number, height: number) {
  const channels = ({ 2: 3, 6: 4 } as Record<number, number>)[png[25]];
  if (!channels || png[24] !== 8 || png[28]) return;
  const chunks = [];
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset);
    if (size > png.length - offset - 12) return;
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") chunks.push(png.subarray(offset + 8, offset + 8 + size));
    if (type === "IEND") break;
    offset += 12 + size;
  }
  const stride = width * channels;
  const encoded = inflateSync(Buffer.concat(chunks), { maxOutputLength: height * (stride + 1) });
  if (encoded.length !== height * (stride + 1)) return;
  const decoded = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const start = y * stride;
    const filtered = y * (stride + 1);
    const filter = encoded[filtered];
    if (filter > 4) return;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? decoded[start + x - channels] : 0;
      const b = y ? decoded[start + x - stride] : 0;
      const c = y && x >= channels ? decoded[start + x - stride - channels] : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? (a + b) >> 1
                : paeth(a, b, c);
      decoded[start + x] = (encoded[filtered + x + 1] + predictor) & 255;
    }
  }
  return { channels, stride, decoded };
}

function annotate(png: Buffer, marks: Mark[], width: number, height: number) {
  const raster = decode(png, width, height);
  if (!raster) return;
  const { channels, stride, decoded } = raster;
  const pixel = (x: number, y: number, white = false) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = y * stride + x * channels;
    decoded[index] = white ? 255 : 32;
    decoded[index + 1] = white ? 255 : 87;
    decoded[index + 2] = white ? 255 : 210;
    if (channels === 4) decoded[index + 3] = 255;
  };
  for (const { index, x, y, width: w, height: h } of marks) {
    const l = Math.max(0, x),
      t = Math.max(0, y),
      r = Math.min(width - 1, x + w - 1),
      b = Math.min(height - 1, y + h - 1);
    if (l >= r || t >= b) continue;
    for (let xx = l; xx <= r; xx++) {
      pixel(xx, t);
      pixel(xx, b);
    }
    for (let yy = t; yy <= b; yy++) {
      pixel(l, yy);
      pixel(r, yy);
    }
    const digits = String(index);
    for (let yy = 0; yy < 14; yy++)
      for (let xx = 0; xx < digits.length * 8 + 3; xx++) pixel(l + xx, t + yy);
    for (let digit = 0; digit < digits.length; digit++) {
      const shape = glyphs[Number(digits[digit])];
      if (!shape) continue;
      for (let yy = 0; yy < 5; yy++)
        for (let xx = 0; xx < 3; xx++)
          if (Number(shape[yy]) & (4 >> xx)) {
            for (let dy = 0; dy < 2; dy++)
              for (let dx = 0; dx < 2; dx++)
                pixel(l + 2 + digit * 8 + xx * 2 + dx, t + 2 + yy * 2 + dy, true);
          }
    }
  }
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    scanlines[start] = 1;
    for (let x = 0; x < stride; x++) {
      const p = y * stride + x;
      scanlines[start + x + 1] = (decoded[p] - (x >= channels ? decoded[p - channels] : 0)) & 255;
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", png.subarray(16, 29)),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function markNativeCapture(png: Buffer | undefined, marks: Mark[]) {
  if (!png) return;
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20);
  if (!width || !height || width > 1600 || height > 1600)
    throw new DesktopToolError("computer_screenshot_invalid");
  try {
    let output = marks.length ? annotate(png, marks, width, height) : png;
    if (!output) throw new DesktopToolError("computer_screenshot_invalid");
    if (output.length > maxBytes && typeof Bun !== "undefined" && typeof Bun.Image === "function") {
      output = Buffer.from(await new Bun.Image(output).png().bytes());
    }
    if (output.length > maxBytes) throw new DesktopToolError("computer_screenshot_invalid");
    return prefix + output.toString("base64");
  } catch {
    // Decoders and compressors can also reject malformed driver images.
    throw new DesktopToolError("computer_screenshot_invalid");
  }
}
