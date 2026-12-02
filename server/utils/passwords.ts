import crypto from "node:crypto";

/**
 * Account passwords: scrypt with a random 16-byte salt per password. Stored as
 *
 *   scrypt$<N>$<r>$<p>$<base64url salt>$<base64url key>
 *
 * so the cost can be raised later without breaking existing hashes (verification uses the stored parameters).
 */

export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };
/** Longer inputs are refused before hashing (scrypt's cost doesn't depend on the length, but there's no reason) */
export const PASSWORD_INPUT_MAX = 1000;

type Params = typeof SCRYPT_PARAMS;

function derive(password: string, salt: Buffer, params: Params) {
  return new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(
      password,
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}

function format(params: Params, salt: Buffer, key: Buffer) {
  return [
    "scrypt",
    params.N,
    params.r,
    params.p,
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join("$");
}

export async function hashPassword(
  password: string,
  params: Params = SCRYPT_PARAMS,
): Promise<string> {
  const salt = crypto.randomBytes(16);
  return format(params, salt, await derive(password, salt, params));
}

/** For startup only (seeding the platform owner) */
export function hashPasswordSync(
  password: string,
  params: Params = SCRYPT_PARAMS,
): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 64 * 1024 * 1024,
  });
  return format(params, salt, key);
}

function parse(stored: string) {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return undefined;
  }
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], "base64url");
  const key = Buffer.from(parts[5], "base64url");
  if (
    ![N, r, p].every((n) => Number.isSafeInteger(n) && n > 0) ||
    N > 1 << 20 ||
    r > 32 ||
    p > 16 ||
    salt.length < 8 ||
    key.length < 16
  ) {
    return undefined;
  }
  return { params: { N, r, p, keylen: key.length }, salt, key };
}

/** Whether `password` matches the stored hash (constant-time comparison). False for malformed input or hashes. */
export async function verifyPassword(
  password: unknown,
  stored: string,
): Promise<boolean> {
  if (typeof password !== "string" || password.length > PASSWORD_INPUT_MAX) {
    return false;
  }
  const parsed = parse(stored);
  if (!parsed) {
    return false;
  }
  const actual = await derive(password, parsed.salt, parsed.params);
  return crypto.timingSafeEqual(actual, parsed.key);
}

/** Sync variant for startup (checking whether ADMIN_PASSWORD changed) */
export function verifyPasswordSync(password: string, stored: string): boolean {
  const parsed = parse(stored);
  if (!parsed) {
    return false;
  }
  const { N, r, p, keylen } = parsed.params;
  const actual = crypto.scryptSync(password, parsed.salt, keylen, {
    N,
    r,
    p,
    maxmem: 64 * 1024 * 1024,
  });
  return crypto.timingSafeEqual(actual, parsed.key);
}

let dummyHash: string | undefined;
/**
 * A hash to verify against when the username doesn't exist, so a login for an unknown user takes as long as one for
 * a known user (no username probing by timing).
 */
export function getDummyHash(): string {
  dummyHash ??= hashPasswordSync(crypto.randomBytes(16).toString("hex"));
  return dummyHash;
}
