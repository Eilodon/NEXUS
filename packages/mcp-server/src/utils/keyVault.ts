/**
 * NEXUS KeyVault — DEK-per-Tenant Cryptographic Architecture
 * ===========================================================
 * Ported from Fortuna Sprint 5 ADR-007, adapted for NEXUS context.
 *
 * Problem with current NEXUS CredentialStore:
 *   All tenant credentials share ONE global encryption key (NEXUS_ENCRYPTION_KEY).
 *   Blast radius of a single key compromise = ALL tenants exposed.
 *   GDPR Art.17 erasure requires scanning/deleting every credential row.
 *
 * Solution — Two-tier key hierarchy:
 *   KEK (Key Encryption Key) — NEXUS_KEK env var, never touches DB
 *     ↓ encrypts per-tenant
 *   DEK (Data Encryption Key) — 32 random bytes per tenant → stored in tenant_deks table
 *     ↓ encrypts
 *   Exchange credentials — apiKey, apiSecret, OAuth tokens
 *
 * Benefits:
 *   - GDPR erasure: DELETE FROM tenant_deks WHERE tenant_id = ?
 *     → all credentials instantly unreadable, no row scanning needed
 *   - Blast radius isolation: compromise of one tenant's credential
 *     does not expose other tenants (each has own DEK)
 *   - Key rotation: re-encrypt one tenant's credentials without touching others
 *   - Backward compat: falls back to global NEXUS_ENCRYPTION_KEY if no KEK
 *     (single-tenant local deploy doesn't need full DEK complexity)
 */

import { randomBytes, createCipheriv, createDecipheriv } from "crypto";

// ─── KEK registry ────────────────────────────────────────────────────────────

let _kekBuffer: Buffer | null = null;

export function initKeyVault(kekHex: string): void {
  if (!kekHex || kekHex.length !== 64) {
    throw new Error("NEXUS_KEK must be 32 bytes (64 hex characters). Generate: openssl rand -hex 32");
  }
  _kekBuffer = Buffer.from(kekHex, "hex");
}

export function isKeyVaultInitialized(): boolean {
  return _kekBuffer !== null;
}

// ─── AES-256-GCM primitives ───────────────────────────────────────────────────

function aesEncrypt(key: Buffer, plaintext: Buffer): Buffer {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Layout: [iv(16)] [authTag(16)] [ciphertext(n)]
  return Buffer.concat([iv, authTag, encrypted]);
}

function aesDecrypt(key: Buffer, ciphertext: Buffer): Buffer {
  const iv = ciphertext.subarray(0, 16);
  const authTag = ciphertext.subarray(16, 32);
  const encrypted = ciphertext.subarray(32);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

// ─── DEK table bootstrap ─────────────────────────────────────────────────────

let _dekTableEnsured = false;

function ensureDEKTable(db: ReturnType<typeof import("better-sqlite3")>): void {
  if (_dekTableEnsured) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_deks (
      tenant_id    TEXT PRIMARY KEY,
      dek_encrypted BLOB NOT NULL,
      created_at   INTEGER NOT NULL,
      rotated_at   INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_tenant_deks_created ON tenant_deks(created_at);
  `);
  _dekTableEnsured = true;
}

// ─── In-process DEK cache (avoids repeated KEK decryption on hot path) ───────

const _dekCache = new Map<string, { dek: Buffer; cachedAt: number }>();
const DEK_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getCachedDEK(tenantId: string): Buffer | null {
  const entry = _dekCache.get(tenantId);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > DEK_CACHE_TTL_MS) {
    _dekCache.delete(tenantId);
    return null;
  }
  return entry.dek;
}

function cacheDEK(tenantId: string, dek: Buffer): void {
  _dekCache.set(tenantId, { dek, cachedAt: Date.now() });
}

export function evictDEKFromCache(tenantId: string): void {
  _dekCache.delete(tenantId);
}

// ─── DEK lifecycle ────────────────────────────────────────────────────────────

function loadDEKFromDB(tenantId: string, db: ReturnType<typeof import("better-sqlite3")>): Buffer | null {
  if (!_kekBuffer) throw new Error("KeyVault not initialized. Call initKeyVault(NEXUS_KEK).");
  ensureDEKTable(db);

  const row = db
    .prepare("SELECT dek_encrypted FROM tenant_deks WHERE tenant_id = ?")
    .get(tenantId) as { dek_encrypted: Buffer } | undefined;

  if (!row) return null;
  return aesDecrypt(_kekBuffer, row.dek_encrypted);
}

function getOrCreateDEK(tenantId: string, db: ReturnType<typeof import("better-sqlite3")>): Buffer {
  // 1. Check in-process cache
  const cached = getCachedDEK(tenantId);
  if (cached) return cached;

  // 2. Load from DB
  const fromDB = loadDEKFromDB(tenantId, db);
  if (fromDB) {
    cacheDEK(tenantId, fromDB);
    return fromDB;
  }

  // 3. Generate new DEK for this tenant
  if (!_kekBuffer) throw new Error("KeyVault not initialized.");
  const dek = randomBytes(32);
  const encryptedDek = aesEncrypt(_kekBuffer, dek);

  ensureDEKTable(db);
  db.prepare("INSERT INTO tenant_deks (tenant_id, dek_encrypted, created_at) VALUES (?, ?, ?)")
    .run(tenantId, encryptedDek, Date.now());

  cacheDEK(tenantId, dek);
  return dek;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Encrypt a string using the tenant's unique DEK.
 * Creates DEK on first use (auto-provision).
 */
export function encryptWithDEK(
  tenantId: string,
  plaintext: string,
  db: ReturnType<typeof import("better-sqlite3")>
): string {
  const dek = getOrCreateDEK(tenantId, db);
  return aesEncrypt(dek, Buffer.from(plaintext, "utf8")).toString("base64");
}

/**
 * Decrypt a base64 ciphertext using the tenant's DEK.
 * Throws CREDENTIAL_ERASED if the DEK was deleted (cryptographic erasure).
 */
export function decryptWithDEK(
  tenantId: string,
  ciphertext: string,
  db: ReturnType<typeof import("better-sqlite3")>
): string {
  // Check cache first
  const cached = getCachedDEK(tenantId);
  if (cached) {
    return aesDecrypt(cached, Buffer.from(ciphertext, "base64")).toString("utf8");
  }

  const dek = loadDEKFromDB(tenantId, db);
  if (!dek) {
    const err = new Error(
      `Credentials for tenant '${tenantId}' are cryptographically erased. ` +
      `Re-connect exchanges via nexus_connect_exchange to create new credentials.`
    );
    (err as Error & { code: string }).code = "CREDENTIAL_ERASED";
    throw err;
  }

  cacheDEK(tenantId, dek);
  return aesDecrypt(dek, Buffer.from(ciphertext, "base64")).toString("utf8");
}

/**
 * Cryptographic erasure: delete the tenant DEK.
 * → All credentials encrypted with this DEK become permanently unreadable.
 * → GDPR Art.17 compliant: instant erasure without row scanning.
 */
export function eraseTenantDEK(
  tenantId: string,
  db: ReturnType<typeof import("better-sqlite3")>
): void {
  ensureDEKTable(db);
  evictDEKFromCache(tenantId);
  db.prepare("DELETE FROM tenant_deks WHERE tenant_id = ?").run(tenantId);
}

/**
 * DEK rotation: generate a new DEK and re-encrypt all credentials.
 * After rotation, any backup containing old ciphertext is permanently dead.
 */
export function rotateDEK(
  tenantId: string,
  db: ReturnType<typeof import("better-sqlite3")>
): { rotatedCredentials: number } {
  if (!_kekBuffer) throw new Error("KeyVault not initialized.");
  ensureDEKTable(db);

  const oldDek = loadDEKFromDB(tenantId, db);
  if (!oldDek) {
    throw new Error(`Cannot rotate DEK for '${tenantId}': no DEK found (tenant erased or never connected).`);
  }

  // Load all credentials encrypted with old DEK
  type CredRow = { id: number; encrypted_key: string; encrypted_secret: string };
  const credRows = db
    .prepare("SELECT id, encrypted_key, encrypted_secret FROM credentials WHERE tenant_id = ?")
    .all(tenantId) as CredRow[];

  // Decrypt with old DEK
  const decrypted = credRows.map(row => ({
    id: row.id,
    key: aesDecrypt(oldDek, Buffer.from(row.encrypted_key, "base64")).toString("utf8"),
    secret: aesDecrypt(oldDek, Buffer.from(row.encrypted_secret, "base64")).toString("utf8"),
  }));

  // Generate new DEK
  const newDek = randomBytes(32);
  const encryptedNewDek = aesEncrypt(_kekBuffer, newDek);

  // Atomic transaction: update DEK + re-encrypt all credentials
  const doRotation = db.transaction(() => {
    db.prepare("UPDATE tenant_deks SET dek_encrypted = ?, rotated_at = ? WHERE tenant_id = ?")
      .run(encryptedNewDek, Date.now(), tenantId);

    const updateStmt = db.prepare(
      "UPDATE credentials SET encrypted_key = ?, encrypted_secret = ? WHERE id = ?"
    );
    for (const cred of decrypted) {
      const newKey = aesEncrypt(newDek, Buffer.from(cred.key, "utf8")).toString("base64");
      const newSecret = aesEncrypt(newDek, Buffer.from(cred.secret, "utf8")).toString("base64");
      updateStmt.run(newKey, newSecret, cred.id);
    }
  });

  doRotation();
  evictDEKFromCache(tenantId); // force reload on next access
  cacheDEK(tenantId, newDek);

  return { rotatedCredentials: credRows.length };
}

export function hasActiveDEK(
  tenantId: string,
  db: ReturnType<typeof import("better-sqlite3")>
): boolean {
  try {
    ensureDEKTable(db);
    return loadDEKFromDB(tenantId, db) !== null;
  } catch {
    return false;
  }
}
