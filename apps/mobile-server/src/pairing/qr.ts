type Matrix = { modules: boolean[][]; addData(value: string): void; make(): void };
type QRConstructor = new (typeNumber: number, errorCorrection: unknown) => Matrix;

const QRCode = require("qrcode-terminal/vendor/QRCode") as QRConstructor;
const levels = require("qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel") as { L: unknown };

export function inviteSvg(value: string) {
  const qr = new QRCode(-1, levels.L);
  qr.addData(value);
  qr.make();
  const quiet = 4;
  const size = qr.modules.length + quiet * 2;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/>`;
  for (let y = 0; y < qr.modules.length; y++)
    for (let x = 0; x < qr.modules.length; x++)
      if (qr.modules[y]?.[x])
        svg += `<rect x="${x + quiet}" y="${y + quiet}" width="1" height="1"/>`;
  return svg + "</svg>";
}
