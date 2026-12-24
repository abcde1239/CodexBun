// Budget the JSON-encoded text, not UTF-16 code units. Leave room for RPC metadata.
export const agentTextBytes = 512 * 1024;
export const agentEnvelopeBytes = 1024 * 1024;
export function fitsAgentText(text: string) {
  return (
    text.length <= agentTextBytes &&
    new TextEncoder().encode(JSON.stringify(text)).length - 2 <= agentTextBytes
  );
}

// Long source excerpts can exceed the ordinary turn deadline before the first response.
export function agentDeadlineMs(text: string) {
  return new TextEncoder().encode(text).length >= 32 * 1024 ? 180_000 : 90_000;
}
