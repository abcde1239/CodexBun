import { createPublicKey, verify } from "node:crypto";
import { signingPublicKey } from "./key.ts";
import { verifyRelease } from "./index.ts";

export function readSignedRelease(raw: string) {
  const key = createPublicKey({
    key: Buffer.from(signingPublicKey, "base64"),
    format: "der",
    type: "spki",
  });
  return verifyRelease(raw, (payload, signature) =>
    verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64")),
  );
}
