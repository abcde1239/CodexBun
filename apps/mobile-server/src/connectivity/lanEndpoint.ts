import { createHash, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import { networkInterfaces } from "node:os";
import { isLanOrigin } from "@codexbun/mobile-protocol/pairing";

export function lanAddress(value: string | undefined, managed: boolean) {
  if (value === undefined) return;
  if (
    !managed ||
    !isLanOrigin(`https://${value}:1`) ||
    !Object.values(networkInterfaces()).some((entries) =>
      entries?.some(
        (entry) => entry.family === "IPv4" && !entry.internal && entry.address === value,
      ),
    )
  )
    throw new Error("LAN pairing requires a desktop-managed service and a local RFC1918 IPv4.");
  return value;
}

export async function lanIdentity(address: string) {
  const { default: forge } = await import("node-forge");
  const { privateKey: key, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const leaf = forge.pki.createCertificate();
  leaf.publicKey = forge.pki.publicKeyFromPem(publicKey);
  leaf.serialNumber = `01${randomBytes(15).toString("hex")}`;
  const now = Date.now();
  const expiresAt = Math.floor(now / 1000) * 1000 + 12 * 60 * 60 * 1000;
  leaf.validity.notBefore = new Date(now - 60 * 1000);
  leaf.validity.notAfter = new Date(expiresAt);
  const subject = [{ name: "commonName", value: address }];
  leaf.setSubject(subject);
  leaf.setIssuer(subject);
  leaf.setExtensions([
    { name: "basicConstraints", critical: true, cA: false },
    { name: "keyUsage", critical: true, digitalSignature: true, keyEncipherment: true },
    { name: "extKeyUsage", serverAuth: true },
    { name: "subjectAltName", altNames: [{ type: 7, ip: address }] },
  ]);
  leaf.sign(forge.pki.privateKeyFromPem(key), forge.md.sha256.create());
  const cert = forge.pki.certificateToPem(leaf);
  const pin = createHash("sha256").update(new X509Certificate(cert).raw).digest("hex");
  return { tls: { cert, key }, pin, expiresAt };
}
