import {
  createPackage,
  escape,
  linkedPart,
  parser,
  partText,
  relationships,
  relNs,
  sheetNs,
  updatePart,
} from "./package.ts";

const workbookPart = "xl/workbook.xml";
export type Cell = string | number | boolean | null;

function column(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function cell(address: string, value: Cell) {
  const root = `<c xmlns="${sheetNs}" r="${address}"`;
  if (typeof value === "string") {
    const encoded = value.replace(/_x(?=[a-f0-9]{4}_)|\r/gi, (match) =>
      match === "\r" ? "_x000D_" : `_x005F_${match[1]}`,
    );
    return `${root} t="inlineStr"><is><t xml:space="preserve">${escape(encoded)}</t></is></c>`;
  }
  if (typeof value === "boolean") return `${root} t="b"><v>${Number(value)}</v></c>`;
  return value === null ? `${root}/>` : `${root}><v>${value}</v></c>`;
}

export function createExcel(sheets: { name: string; rows: Cell[][] }[]) {
  const parts = sheets.map(({ rows }, index): [string, string, string] => [
    `xl/worksheets/sheet${index + 1}.xml`,
    "spreadsheetml.worksheet",
    `<worksheet xmlns="${sheetNs}"><sheetData>${rows
      .map(
        (row, i) =>
          `<row r="${i + 1}">${row.map((value, j) => cell(`${column(j)}${i + 1}`, value)).join("")}</row>`,
      )
      .join("")}</sheetData></worksheet>`,
  ]);
  return createPackage(
    workbookPart,
    [
      [
        workbookPart,
        "spreadsheetml.sheet.main",
        `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><sheets>${sheets
          .map(
            ({ name }, i) =>
              `<sheet name="${escape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
          )
          .join("")}</sheets></workbook>`,
      ],
      ...parts,
    ],
    {
      "xl/_rels/workbook.xml.rels": relationships(
        sheets.map((_, i) => ["worksheet", `worksheets/sheet${i + 1}.xml`]),
      ),
    },
  );
}

export function updateExcel(
  parts: Map<string, Uint8Array>,
  sheet: string,
  address: string,
  value: Cell,
) {
  const workbook = parser();
  let id: string | undefined;
  workbook.on("opentag", (tag) => {
    if (tag.uri !== sheetNs || tag.local !== "sheet" || tag.attributes.name?.value !== sheet)
      return;
    if (id) throw Error("Worksheet name is ambiguous.");
    id = Object.values(tag.attributes).find(
      (attr) => attr.local === "id" && attr.uri === relNs,
    )?.value;
  });
  workbook.write(partText(parts, workbookPart)).close();
  if (!id) throw Error("Worksheet was not found.");
  const path = linkedPart(parts, workbookPart, id, "worksheet");
  const body = partText(parts, path);
  const reader = parser();
  let tagStart = -1;
  let start = -1;
  let end = -1;
  let target = false;
  let safe = true;
  reader.on("opentagstart", () => {
    tagStart = body.lastIndexOf("<", reader.position - 1);
  });
  reader.on("opentag", (tag) => {
    if (tag.uri !== sheetNs) return;
    if (tag.local === "c" && tag.attributes.r?.value === address) {
      if (start >= 0) throw Error("Cell address is ambiguous.");
      start = tagStart;
      target = true;
      safe = !tag.attributes.cm && !tag.attributes.vm;
    } else if (target && tag.local === "f") safe = false;
  });
  reader.on("closetag", (tag) => {
    if (target && tag.uri === sheetNs && tag.local === "c") {
      end = reader.position;
      target = false;
    }
  });
  reader.write(body).close();
  if (!safe || start < 0 || end < start) throw Error("An existing scalar cell is required.");
  const style = /^<[^>]*?\s+s\s*=\s*["']([0-9]+)["']/.exec(body.slice(start, end))?.[1];
  const replacement = cell(address, value);
  return updatePart(
    parts,
    path,
    body.slice(0, start) +
      (style ? replacement.replace(` r=`, ` s="${style}" r=`) : replacement) +
      body.slice(end),
  );
}
