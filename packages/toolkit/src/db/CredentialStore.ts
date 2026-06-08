/**
 * CredentialStore — DEK-per-tenant AES-256-GCM encryption
 *
 * Upgraded from Fortuna ADR-007:
 *   Single global KEK → DEK-per-tenant
 *   - Each tenant has a unique 32-byte DEK encrypted under the global KEK
 *   - Erasure = delete DEK → all tenant credentials permanently unreadable
 *   - GDPR Art.17 compliant: instant erasure without scanning credential rows
 *   - DEK cache (5 min) avoids repeated KEK operations on hot path
 */

import {
  createCipheriv, createDecipheriv, randomBytes,
  createHmac, timingSafeEqual,
} from "crypto";
import { getDatabase } from "./Database.js";
import type { Exchange } from "../types.js";

// ─── KEK (global, from env) ───────────────────────────────────────────────────

let _kek: Buffer | null = null;

export function initEncryption(hexKey: string): void {
  if (hexKey.length !== 64) throw new Error("NEXUS_ENCRYPTION_KEY must be 32 bytes (64 hex chars)");
  _kek = Buffer.from(hexKey, "hex");
}

function getKEK(): Buffer {
  if (!_kek) {
    const k = process.env.NEXUS_ENCRYPTION_KEY;
    if (!k) throw new Error("Encryption not initialized. Call initEncryption() first.");
    initEncryption(k);
  }
  return _kek!;
}

// ─── DEK registry (in-memory cache, 5 min TTL) ───────────────────────────────

interface CachedDEK { dek: Buffer; expiresAt: number; }
const dekCache = new Map<string, CachedDEK>();
const DEK_CACHE_TTL_MS = 5 * 60 * 1000;

function ensureDEKTable(): void {
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS tenant_deks (
      tenant_id     TEXT PRIMARY KEY,
      encrypted_dek TEXT NOT NULL,
      dek_hmac      TEXT NOT NULL,
      dek_version   INTEGER NOT NULL DEFAULT 1,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
  `);
}

// ─── DEK wrap / unwrap ────────────────────────────────────────────────────────

interface DEKEnvelope {
  encryptedDek: string;
  dekHmac: string;
  version: number;
}

function wrapDEK(kek: Buffer, dek: Buffer, tenantId: string, version = 1): DEKEnvelope {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", kek, iv);
  const encrypted = Buffer.concat([cipher.update(dek), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const encryptedDek = Buffer.concat([iv, authTag, encrypted]).toString("base64");
  const dekHmac = createHmac("sha256", kek)
    .update(`${tenantId}:${encryptedDek}`)
    .digest("hex");
  return { encryptedDek, dekHmac, version };
}

function unwrapDEK(kek: Buffer, envelope: DEKEnvelope, tenantId: string): Buffer {
  // Verify HMAC — constant-time to prevent timing attacks
  const expected = Buffer.from(
    createHmac("sha256", kek).update(`${tenantId}:${envelope.encryptedDek}`).digest("hex")
  );
  const actual = Buffer.from(envelope.dekHmac);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error(`DEK HMAC verification failed for tenant '${tenantId}' — possible tampering.`);
  }
  const buf = Buffer.from(envelope.encryptedDek, "base64");
  const iv = buf.subarray(0, 16);
  const tag = buf.subarray(16, 32);
  const enc = buf.subarray(32);
  const decipher = createDecipheriv("aes-256-gcm", kek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

function getOrCreateDEK(tenantId: string): Buffer {
  // Cache hit
  const cached = dekCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now()) return cached.dek;

  ensureDEKTable();
  const kek = getKEK();

  // Load from DB
  const row = getDatabase()
    .prepare("SELECT encrypted_dek, dek_hmac, dek_version FROM tenant_deks WHERE tenant_id = ?")
    .get(tenantId) as { encrypted_dek: string; dek_hmac: string; dek_version: number } | undefined;

  if (row) {
    const dek = unwrapDEK(kek, { encryptedDek: row.encrypted_dek, dekHmac: row.dek_hmac, version: row.dek_version }, tenantId);
    dekCache.set(tenantId, { dek, expiresAt: Date.now() + DEK_CACHE_TTL_MS });
    return dek;
  }

  // Generate new DEK for this tenant
  const dek = randomBytes(32);
  const env = wrapDEK(kek, dek, tenantId);
  const now = Date.now();
  getDatabase()
    .prepare("INSERT INTO tenant_deks (tenant_id, encrypted_dek, dek_hmac, dek_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(tenantId, env.encryptedDek, env.dekHmac, env.version, now, now);

  dekCache.set(tenantId, { dek, expiresAt: Date.now() + DEK_CACHE_TTL_MS });
  return dek;
}

// ─── Per-tenant encrypt / decrypt ─────────────────────────────────────────────

function encryptWithDEK(plaintext: string, dek: Buffer): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", dek, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

function decryptWithDEK(ciphertext: string, dek: Buffer): string {
  const buf = Buffer.from(ciphertext, "base64");
  const decipher = createDecipheriv("aes-256-gcm", dek, buf.subarray(0, 16));
  decipher.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([decipher.update(buf.subarray(32)), decipher.final()]).toString("utf8");
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function saveCredential(
  tenantId: string,
  exchange: Exchange,
  apiKey: string,
  secret: string,
  label?: string,
  oauth?: { accessToken?: string; refreshToken?: string; expiresAt?: number }
): void {
  const dek = getOrCreateDEK(tenantId);
  const now = Date.now();
  getDatabase()
    .prepare(`
      INSERT INTO credentials (exchange, tenant_id, encrypted_key, encrypted_secret, label, oauth_access, oauth_refresh, oauth_expiry, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(exchange, tenant_id) DO UPDATE SET
        encrypted_key=excluded.encrypted_key,
        encrypted_secret=excluded.encrypted_secret,
        label=excluded.label,
        oauth_access=excluded.oauth_access,
        oauth_refresh=excluded.oauth_refresh,
        oauth_expiry=excluded.oauth_expiry,
        updated_at=excluded.updated_at
    `)
    .run(
      exchange, tenantId,
      encryptWithDEK(apiKey, dek),
      encryptWithDEK(secret, dek),
      label ?? null,
      oauth?.accessToken ? encryptWithDEK(oauth.accessToken, dek) : null,
      oauth?.refreshToken ? encryptWithDEK(oauth.refreshToken, dek) : null,
      oauth?.expiresAt ?? null,
      now, now
    );
}

export function getCredential(tenantId: string, exchange: Exchange): { key: string; secret: string } | null {
  const row = getDatabase()
    .prepare("SELECT encrypted_key, encrypted_secret FROM credentials WHERE tenant_id=? AND exchange=?")
    .get(tenantId, exchange) as { encrypted_key: string; encrypted_secret: string } | undefined;
  if (!row) return null;
  const dek = getOrCreateDEK(tenantId);
  return { key: decryptWithDEK(row.encrypted_key, dek), secret: decryptWithDEK(row.encrypted_secret, dek) };
}

export function deleteCredential(tenantId: string, exchange: Exchange): boolean {
  const result = getDatabase()
    .prepare("DELETE FROM credentials WHERE tenant_id=? AND exchange=?")
    .run(tenantId, exchange);
  return (result.changes ?? 0) > 0;
}

export function listConnectedExchanges(tenantId: string): Exchange[] {
  const rows = getDatabase()
    .prepare("SELECT exchange FROM credentials WHERE tenant_id=?")
    .all(tenantId) as { exchange: Exchange }[];
  return rows.map(r => r.exchange);
}

/**
 * ADR-007: Cryptographic erasure.
 * Deletes the tenant DEK → all credentials become permanently unreadable.
 * GDPR Art.17 compliant: instant erasure, no data scanning needed.
 */
export function eraseTenantCredentials(tenantId: string): {
  erased: boolean; tenantId: string; erasedAt: string; credentialsAffected: number;
} {
  ensureDEKTable();
  dekCache.delete(tenantId); // evict from cache immediately

  // Count how many credentials will be made unreadable
  const countRow = getDatabase()
    .prepare("SELECT COUNT(*) as cnt FROM credentials WHERE tenant_id=?")
    .get(tenantId) as { cnt: number };

  // Delete DEK — credentials remain in DB but are permanently unreadable
  getDatabase().prepare("DELETE FROM tenant_deks WHERE tenant_id=?").run(tenantId);

  const erasedAt = new Date().toISOString();
  console.error(`[NEXUS:CryptoErasure] Tenant '${tenantId}' erased at ${erasedAt}. ${countRow.cnt} credential(s) now permanently unreadable.`);

  return { erased: true, tenantId, erasedAt, credentialsAffected: countRow.cnt };
}

/**
 * ADR-005: Proactive OAuth token refresh check.
 * Returns true if token expires within threshold (default 5 minutes).
 */
export function isTokenExpiringSoon(tenantId: string, exchange: Exchange, thresholdMs = 5 * 60 * 1000): boolean {
  const row = getDatabase()
    .prepare("SELECT oauth_expiry FROM credentials WHERE tenant_id=? AND exchange=?")
    .get(tenantId, exchange) as { oauth_expiry: number | null } | undefined;
  if (!row?.oauth_expiry) return false;
  return Date.now() + thresholdMs >= row.oauth_expiry;
}

export function updateOAuthToken(tenantId: string, exchange: Exchange, accessToken: string, expiresAt: number, refreshToken?: string): void {
  const dek = getOrCreateDEK(tenantId);
  getDatabase()
    .prepare(`UPDATE credentials SET oauth_access=?, oauth_expiry=?, ${refreshToken ? "oauth_refresh=?," : ""} updated_at=? WHERE tenant_id=? AND exchange=?`)
    .run(...(refreshToken
      ? [encryptWithDEK(accessToken, dek), expiresAt, encryptWithDEK(refreshToken, dek), Date.now(), tenantId, exchange]
      : [encryptWithDEK(accessToken, dek), expiresAt, Date.now(), tenantId, exchange]
    ));
}
