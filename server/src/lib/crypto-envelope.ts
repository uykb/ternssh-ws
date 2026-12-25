export interface EnvelopeContext {
  table: string;
  userId: string;
  recordId: string;
}

const ENVELOPE_PREFIX = "enc:v1:";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let warnedUnencryptedOnce = false;

interface ParsedMasterKeys {
  activeKid: string;
  keys: Map<string, string>;
}

const derivedKeyCache = new Map<string, Promise<Uint8Array>>();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function tryDecodeHex32(raw: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function tryDecodeBase6432(raw: string): Uint8Array | null {
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded =
      normalized.length % 4 === 0
        ? normalized
        : normalized + "=".repeat(4 - (normalized.length % 4));
    const decoded = base64ToBytes(padded);
    return decoded.length === 32 ? decoded : null;
  } catch {
    return null;
  }
}

function getMasterKeyBytes(rawMaterial: string): Promise<Uint8Array> {
  const cached = derivedKeyCache.get(rawMaterial);
  if (cached) return cached;

  const promise = (async () => {
    const hexBytes = tryDecodeHex32(rawMaterial);
    if (hexBytes) return hexBytes;

    const b64Bytes = tryDecodeBase6432(rawMaterial);
    if (b64Bytes) return b64Bytes;

    const digest = await crypto.subtle.digest(
      "SHA-256",
      textEncoder.encode(rawMaterial),
    );
    return new Uint8Array(digest);
  })();

  derivedKeyCache.set(rawMaterial, promise);
  return promise;
}

function parseMasterKeys(env?: Env): ParsedMasterKeys | null {
  const raw = env?.CREDENTIAL_MASTER_KEYS?.trim();
  if (!raw) return null;

  const keys = new Map<string, string>();
  let activeKid: string | null = null;

  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [kid, val] of Object.entries(parsed)) {
        const cleanKid = kid.trim();
        if (cleanKid && typeof val === "string" && val.trim()) {
          if (!activeKid) activeKid = cleanKid;
          keys.set(cleanKid, val.trim());
        }
      }
      if (activeKid && keys.size > 0) {
        return { activeKid, keys };
      }
    } catch {
      // Fall through to delimited parsing
    }
  }

  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const entry of entries) {
    const colonIdx = entry.indexOf(":");
    const eqIdx = entry.indexOf("=");
    let sepIdx = -1;
    if (colonIdx > 0 && eqIdx > 0) {
      sepIdx = Math.min(colonIdx, eqIdx);
    } else if (colonIdx > 0) {
      sepIdx = colonIdx;
    } else if (eqIdx > 0) {
      // Guard against base64 padding '=' at the end of a bare key
      const candidateKid = entry.slice(0, eqIdx).trim();
      const candidateVal = entry.slice(eqIdx + 1).trim();
      if (candidateKid && candidateVal && !candidateVal.startsWith("=")) {
        sepIdx = eqIdx;
      }
    }

    if (sepIdx > 0) {
      const kid = entry.slice(0, sepIdx).trim();
      const material = entry.slice(sepIdx + 1).trim();
      if (kid && material && !kid.includes(":")) {
        if (!activeKid) activeKid = kid;
        keys.set(kid, material);
      }
    } else {
      const kid = "v1";
      if (!activeKid) activeKid = kid;
      keys.set(kid, entry);
    }
  }

  if (!activeKid || keys.size === 0) return null;
  return { activeKid, keys };
}

function buildAad(ctx: EnvelopeContext): Uint8Array {
  return textEncoder.encode(`${ctx.table}:${ctx.userId}:${ctx.recordId}`);
}

export function isEnvelopeEncryptionEnabled(env: Env): boolean {
  return parseMasterKeys(env) !== null;
}

export function isEncryptedEnvelope(value: string): boolean {
  return typeof value === "string" && value.startsWith(ENVELOPE_PREFIX);
}

export class EnvelopeEncryptionRequiredError extends Error {
  constructor(
    message = "CREDENTIAL_MASTER_KEYS must be configured before storing encrypted secrets",
  ) {
    super(message);
    this.name = "EnvelopeEncryptionRequiredError";
  }
}

/**
 * Fail-closed variant for new secret vaults (env sets, Gocker API tokens).
 * Never silently falls back to plaintext.
 */
export async function encryptSecretStrict(
  env: Env,
  plaintext: string,
  ctx: EnvelopeContext,
): Promise<string> {
  if (!isEnvelopeEncryptionEnabled(env)) {
    throw new EnvelopeEncryptionRequiredError();
  }
  return encryptSecret(env, plaintext, ctx);
}

export async function encryptSecret(
  env: Env,
  plaintext: string,
  ctx: EnvelopeContext,
): Promise<string> {
  const parsed = parseMasterKeys(env);
  if (!parsed) {
    if (!warnedUnencryptedOnce) {
      warnedUnencryptedOnce = true;
      console.warn(
        "[security] CREDENTIAL_MASTER_KEYS is not configured; credentials will remain stored in plaintext.",
      );
    }
    return plaintext;
  }

  const rawKek = parsed.keys.get(parsed.activeKid);
  if (!rawKek) {
    throw new Error("Active master key not found");
  }

  const kekBytes = await getMasterKeyBytes(rawKek);
  const kek = await crypto.subtle.importKey(
    "raw",
    kekBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );

  const dekBytes = crypto.getRandomValues(new Uint8Array(32));
  const dekIv = crypto.getRandomValues(new Uint8Array(12));
  const dataIv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildAad(ctx);

  const wrappedDekBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: dekIv, additionalData: aad },
    kek,
    dekBytes,
  );

  const dek = await crypto.subtle.importKey(
    "raw",
    dekBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );

  const ctBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: dataIv, additionalData: aad },
    dek,
    textEncoder.encode(plaintext),
  );

  return [
    "enc",
    "v1",
    parsed.activeKid,
    bytesToBase64(new Uint8Array(wrappedDekBuf)),
    bytesToBase64(dekIv),
    bytesToBase64(dataIv),
    bytesToBase64(new Uint8Array(ctBuf)),
  ].join(":");
}

export async function decryptSecret(
  env: Env,
  stored: string,
  ctx: EnvelopeContext,
): Promise<string> {
  if (!isEncryptedEnvelope(stored)) {
    return stored;
  }

  const parts = stored.split(":");
  if (parts.length !== 7 || parts[0] !== "enc" || parts[1] !== "v1") {
    throw new Error("Malformed encrypted credential envelope");
  }

  const [, , kid, wrappedDekB64, dekIvB64, dataIvB64, ctB64] = parts;
  const parsed = parseMasterKeys(env);
  const rawKek = parsed?.keys.get(kid);
  if (!rawKek) {
    throw new Error(`Master key "${kid}" is not configured for decryption`);
  }

  const kekBytes = await getMasterKeyBytes(rawKek);
  const kek = await crypto.subtle.importKey(
    "raw",
    kekBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

  const aad = buildAad(ctx);
  const dekBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(dekIvB64), additionalData: aad },
    kek,
    base64ToBytes(wrappedDekB64),
  );

  const dek = await crypto.subtle.importKey(
    "raw",
    dekBuf,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

  const ptBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(dataIvB64), additionalData: aad },
    dek,
    base64ToBytes(ctB64),
  );

  return textDecoder.decode(ptBuf);
}

export async function computeDedupHmac(
  env: Env,
  userId: string,
  plaintext: string,
): Promise<string> {
  const payload = textEncoder.encode(`${userId}\0${plaintext}`);
  const parsed = parseMasterKeys(env);

  if (!parsed) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      textEncoder.encode(`ternssh-dedup:${userId}\0${plaintext}`),
    );
    return bytesToHex(new Uint8Array(digest));
  }

  const rawKek = parsed.keys.get(parsed.activeKid)!;
  const keyBytes = await getMasterKeyBytes(rawKek);
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", hmacKey, payload);
  return bytesToHex(new Uint8Array(sig));
}

export function maskSecretPreview(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";

  if (trimmed.includes("BEGIN ") && trimmed.includes("PRIVATE KEY")) {
    if (trimmed.includes("OPENSSH PRIVATE KEY")) {
      return "OpenSSH Key ••••";
    }
    if (trimmed.includes("RSA PRIVATE KEY")) {
      return "RSA Key ••••";
    }
    if (trimmed.includes("EC PRIVATE KEY")) {
      return "EC Key ••••";
    }
    if (trimmed.includes("ENCRYPTED PRIVATE KEY")) {
      return "Encrypted Key ••••";
    }
    return "Private Key ••••";
  }

  if (trimmed.length <= 4) {
    return "••••";
  }

  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 1)}••••${trimmed.slice(-1)}`;
  }

  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}
