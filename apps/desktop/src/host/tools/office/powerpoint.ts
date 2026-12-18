import {
  createPackage,
  drawingNs,
  escape,
  linkedPart,
  parser,
  partText,
  relationships,
  relNs,
  slideNs,
  updatePart,
} from "./package.ts";

const mainPart = "ppt/presentation.xml";
const dimensions = { width: 12192000, height: 6858000 };
const presentationNs = `xmlns:p="${slideNs}" xmlns:a="${drawingNs}" xmlns:r="${relNs}"`;
const treeHead =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const colors =
  '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/>';
const useMasterColors = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
const themeColors = Object.entries({
  dk1: "182533",
  lt1: "FFFFFF",
  dk2: "293A4D",
  lt2: "EEF4FA",
  accent1: "23639C",
  accent2: "00826A",
  accent3: "A24427",
  accent4: "6751A2",
  accent5: "947000",
  accent6: "317486",
  hlink: "136AB2",
  folHlink: "684282",
})
  .map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`)
  .join("");
const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const fonts = '<a:latin typeface="Aptos"/><a:ea typeface=""/><a:cs typeface=""/>';
const theme = `<a:theme xmlns:a="${drawingNs}" name="CodexBun"><a:themeElements><a:clrScheme name="CodexBun">${themeColors}</a:clrScheme><a:fontScheme name="Office"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map((n) => `<a:ln w="${n}">${fill}</a:ln>`).join("")}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

function textBox(
  id: number,
  name: string,
  top: number,
  height: number,
  size: number,
  text: string[],
) {
  const paragraphs = text
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" sz="${size}"${id === 2 ? ' b="1"' : ""}/><a:t xml:space="preserve">${escape(line)}</a:t></a:r></a:p>`,
    )
    .join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="650000" y="${top}"/><a:ext cx="10892000" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs || "<a:p/>"}</p:txBody></p:sp>`;
}

export function createPowerPoint(slides: { title: string; paragraphs: string[] }[]) {
  const slideParts = slides.map(({ title, paragraphs }, i): [string, string, string] => [
    `ppt/slides/slide${i + 1}.xml`,
    "presentationml.slide",
    `<p:sld ${presentationNs}><p:cSld><p:spTree>${treeHead}${textBox(2, "Title", 450000, 950000, 3200, [title])}${textBox(3, "Body", 1550000, 4650000, 2200, paragraphs)}</p:spTree></p:cSld>${useMasterColors}</p:sld>`,
  ]);
  const relations = Object.fromEntries(
    slides.map((_, i) => [
      `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      relationships([["slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    ]),
  );
  return createPackage(
    mainPart,
    [
      [
        mainPart,
        "presentationml.presentation.main",
        `<p:presentation ${presentationNs}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${dimensions.width}" cy="${dimensions.height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
      ],
      [
        "ppt/slideMasters/slideMaster1.xml",
        "presentationml.slideMaster",
        `<p:sldMaster ${presentationNs}><p:cSld><p:spTree>${treeHead}</p:spTree></p:cSld>${colors}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
      ],
      [
        "ppt/slideLayouts/slideLayout1.xml",
        "presentationml.slideLayout",
        `<p:sldLayout ${presentationNs} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${treeHead}</p:spTree></p:cSld>${useMasterColors}</p:sldLayout>`,
      ],
      ["ppt/theme/theme1.xml", "theme", theme],
      ...slideParts,
    ],
    {
      "ppt/_rels/presentation.xml.rels": relationships([
        ["slideMaster", "slideMasters/slideMaster1.xml"],
        ...slides.map((_, i): [string, string] => ["slide", `slides/slide${i + 1}.xml`]),
      ]),
      "ppt/slideMasters/_rels/slideMaster1.xml.rels": relationships([
        ["slideLayout", "../slideLayouts/slideLayout1.xml"],
        ["theme", "../theme/theme1.xml"],
      ]),
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relationships([
        ["slideMaster", "../slideMasters/slideMaster1.xml"],
      ]),
      ...relations,
    },
  );
}

export function updatePowerPoint(
  parts: Map<string, Uint8Array>,
  slide: number,
  expected: string,
  replacement: string,
) {
  const presentation = parser();
  let index = 0;
  let id: string | undefined;
  presentation.on("opentag", (tag) => {
    if (tag.uri !== slideNs || tag.local !== "sldId" || ++index !== slide) return;
    id = Object.values(tag.attributes).find(
      (attr) => attr.local === "id" && attr.uri === relNs,
    )?.value;
  });
  presentation.write(partText(parts, mainPart)).close();
  if (!id) throw Error("Slide was not found.");
  const path = linkedPart(parts, mainPart, id, "slide");
  const body = partText(parts, path);
  const reader = parser();
  let start = -1;
  let value = "";
  let insideRun = false;
  const matches: { start: number; end: number }[] = [];
  reader.on("opentag", (tag) => {
    if (tag.uri !== drawingNs) return;
    if (tag.local === "r") insideRun = true;
    if (insideRun && tag.local === "t" && !tag.isSelfClosing) {
      start = reader.position;
      value = "";
    }
  });
  reader.on("text", (text) => {
    if (start >= 0) value += text;
  });
  reader.on("cdata", (text) => {
    if (start >= 0) value += text;
  });
  reader.on("closetag", (tag) => {
    if (tag.uri !== drawingNs) return;
    if (tag.local === "r") insideRun = false;
    if (tag.local !== "t" || start < 0) return;
    if (value === expected)
      matches.push({ start, end: body.lastIndexOf("<", reader.position - 1) });
    start = -1;
  });
  if (!expected || !replacement.trim())
    throw Error("Expected and replacement slide text must be nonempty.");
  reader.write(body).close();
  if (matches.length !== 1) throw Error("Expected exactly one matching text run on the slide.");
  const [match] = matches;
  return updatePart(
    parts,
    path,
    body.slice(0, match.start) + escape(replacement) + body.slice(match.end),
  );
}
