import { expect, test } from "vite-plus/test";
import { MAX_IMAGE_BYTES, MAX_IMAGES, validateImageInputs } from "@shared/composer/imageInput.ts";

const png = "data:image/png;base64,iVBORw0KGgo=";
const jpeg = "data:image/jpeg;base64,/9j/";

test("accepts only bounded, signature-matched canonical inline inputs", () => {
  expect([MAX_IMAGES, MAX_IMAGE_BYTES]).toEqual([20, 1024 * 1024]);
  expect(validateImageInputs(undefined)).toEqual([]);
  expect(validateImageInputs([])).toEqual([]);
  expect(validateImageInputs([png, jpeg])).toEqual([png, jpeg]);
  const sized = (size: number) => {
    const bytes = Buffer.alloc(size);
    bytes.set([0xff, 0xd8, 0xff]);
    return `data:image/jpeg;base64,${bytes.toString("base64")}`;
  };
  const limit = sized(MAX_IMAGE_BYTES);
  expect(validateImageInputs([limit, limit])).toEqual([limit, limit]);
  for (const value of [
    null,
    png,
    {},
    [null],
    Array(1),
    Array(MAX_IMAGES + 1).fill(png),
    [sized(MAX_IMAGE_BYTES + 1)],
    ["C:\\private.png"],
    ["file:///private.png"],
    ["https://example.test/image.png"],
    [png.replace("png", "gif")],
    [png.replace("png", "jpeg")],
    [jpeg.replace("jpeg", "png")],
    [png.slice(0, -1)],
    [png + "\n"],
    [png.replace("o=", "p=")],
    [jpeg + "AAB="],
    [jpeg + "AB=="],
    [jpeg + "A=== "],
    [jpeg + "A=AA"],
    [jpeg.replaceAll("/9j/", "_9j_")],
    ["data:image/png;base64,"],
    ["data:image/png;base64,iVBORw=="],
    ["data:image/jpeg;base64,AA=="],
  ]) {
    expect(() => validateImageInputs(value)).toThrow(/^Expected /);
  }
});
