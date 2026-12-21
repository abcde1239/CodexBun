// Keep release channels, never export arbitrary build metadata or machine labels.
export function diagnosticVersion(raw?: string) {
  if (!raw || raw.length > 96) return;
  return /^(?:v|codex-cli )?(\d{1,9}(?:\.\d{1,9}){1,3}(?:-(?:alpha|beta|rc|preview|canary|nightly)(?:[.-]?\d{1,10})?)?)(?:\+[\w.-]+)?$/u.exec(
    raw.trim(),
  )?.[1];
}
