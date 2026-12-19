import { assessOfflineFile } from "../src/host/app/observability/offlineAssessment.ts";
import { verifyExport } from "../src/host/app/observability/verifyExport.ts";

const [mode, input, file, ...extra] = process.argv.slice(2);
try {
  if ((mode === "--verify" || mode === "--template") && input && file === undefined) {
    const { templates, ...summary } = await verifyExport(input);
    if (mode === "--verify") {
      process.stdout.write(JSON.stringify(summary) + "\n");
      if (!summary.complete) process.exitCode = 1;
    } else {
      if (!summary.complete || !templates) throw new Error();
      if (templates.length === 0) {
        process.stderr.write("Verified export has no assessable submissions.\n");
        process.exitCode = 1;
      } else {
        process.stdout.write(templates.map((task) => JSON.stringify(task) + "\n").join(""));
      }
    }
  } else if (mode === "--against" && input && file && !extra.length) {
    const verified = await verifyExport(input);
    if (!verified.complete || !verified.templates) throw new Error();
    process.stdout.write(await assessOfflineFile(file, verified.templates));
  } else if (mode && !mode.startsWith("--") && input === undefined) {
    process.stdout.write(await assessOfflineFile(mode));
  } else {
    process.stderr.write(
      "Usage: bun apps/desktop/scripts/assess-execution.ts <assessments.jsonl> | --verify <export-dir> | --template <export-dir> | --against <export-dir> <assessments.jsonl>\n",
    );
    process.exitCode = 2;
  }
} catch {
  process.stderr.write("Assessment input is invalid, unreadable, oversized, or incomplete.\n");
  process.exitCode = 1;
}
