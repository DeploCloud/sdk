import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { PackageError } from "./error.js";
import { readDepx, writeDepx } from "./zip.js";

// A trusted key is written "ed25519:<base64url of the 32-byte public key>".
export interface SigningKey {
  publicKey: string;
  privateKey: string;
}

const publicOf = (k: ReturnType<typeof createPublicKey>) =>
  `ed25519:${(k.export({ format: "jwk" }) as { x: string }).x}`;

export function generateSigningKey(): SigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicOf(publicKey),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

// The signature covers checksums.sha256, which hashes every other file, manifest included.
export function signDepx(zip: Uint8Array, privateKeyPem: string): Uint8Array {
  const files = readDepx(zip);
  const sums = files.get("checksums.sha256");
  if (!sums)
    throw new PackageError("checksums", "checksums.sha256 is missing: build the package first");
  const key = createPrivateKey(privateKeyPem);
  const sig = {
    key: publicOf(createPublicKey(key)),
    sig: sign(null, sums, key).toString("base64"),
  };
  files.set("signature.sig", new TextEncoder().encode(`${JSON.stringify(sig)}\n`));
  return writeDepx(files);
}

// Offline: the trusted key that signed these files, or null. Run after the checksums passed.
export function signedBy(
  files: Map<string, Uint8Array>,
  trusted: readonly string[],
): string | null {
  const raw = files.get("signature.sig");
  const sums = files.get("checksums.sha256");
  if (!raw || !sums) return null;
  try {
    const { key, sig } = JSON.parse(new TextDecoder().decode(raw)) as { key: string; sig: string };
    if (!trusted.includes(key) || !key.startsWith("ed25519:")) return null;
    const pub = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: key.slice(8) },
      format: "jwk",
    });
    return verify(null, sums, pub, Buffer.from(sig, "base64")) ? key : null;
  } catch {
    return null;
  }
}
