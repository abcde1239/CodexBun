import type { CheckCounts } from "@codexbun/mobile-protocol/checks";

// A deliberately strict TAP 13 subset: one flat stream of numbered points,
// one plan, optional SKIP and opaque indented diagnostic blocks. Nested TAP
// and TODO cannot be represented accurately by our three counters.
export const maxCheckReportOutput = 32 * 1024;
const maxLines = 4096;
const point = /^(ok|not ok) +([1-9]\d{0,3})(?= |$)/;
const skip = /^# +SKIP(?: [^#]*)?$/i;
const plan = /^1\.\.(0|[1-9]\d{0,3})(?= |$)/;

export function readTapCounts(output: string): CheckCounts | undefined {
  if (!output.endsWith("\n") || output.length > maxCheckReportOutput) return;
  const normalized = output.replaceAll("\r\n", "\n");
  if (/[\p{Cc}\p{Cf}]/u.test(normalized.replaceAll("\n", "").replaceAll("\t", ""))) return;
  const lines = normalized.slice(0, -1).split("\n");
  if (lines[0] !== "TAP version 13" || lines.length > maxLines) return;

  let declared: number | undefined;
  let tailPlan = false;
  let seen = 0;
  let diagnostic: number | undefined;
  let afterPoint = false;
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (diagnostic !== undefined) {
      if (line.trim()) {
        const indent = line.search(/[^ ]/);
        if (indent < diagnostic) return;
        if (indent === diagnostic) {
          const content = line.trimEnd().slice(indent);
          if (content === "...") diagnostic = undefined;
          else if (!/^[\w-]+:(?: |$)/.test(content)) return;
        }
      }
      continue;
    }
    if (afterPoint && /^ {2,}--- *$/.test(line)) {
      diagnostic = line.indexOf("-");
      continue;
    }
    afterPoint = false;
    if (!line.trim() || line.startsWith("#")) continue;
    const planned = plan.exec(line);
    if (planned) {
      const directive = line.slice(planned[0].length).trim();
      if (declared !== undefined || (directive && (planned[1] !== "0" || !skip.test(directive))))
        return;
      declared = Number(planned[1]);
      tailPlan = seen > 0;
      continue;
    }
    if (tailPlan) return;
    const tested = point.exec(line);
    if (!tested || Number(tested[2]) !== ++seen || (declared !== undefined && seen > declared))
      return;
    const passed = tested[1] === "ok";
    const directive = line.indexOf("#", tested[0].length);
    if (directive !== -1) {
      if (!passed || line[directive - 1] !== " " || !skip.test(line.slice(directive))) return;
      counts.skipped++;
    } else if (passed) counts.passed++;
    else counts.failed++;
    afterPoint = true;
  }
  if (diagnostic === undefined && declared === seen) return counts;
}
