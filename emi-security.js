// emi-security.js - Encryption, PII Masking, Role-Based Access & Input Validators

const DEFAULT_VAULT_SALT = 'BizPerform-EMI-Vault-v1-Salt';
const LOCAL_KEY_STORAGE = 'emi_vault_passphrase_v1';

/**
 * Mask PAN (e.g. ABCDE1234F -> ABCDE****F)
 */
export function maskPAN(pan) {
    const s = String(pan || '').trim().toUpperCase();
    if (!s) return '';
    if (s.length <= 4) return '*'.repeat(s.length);
    if (s.length === 10) return s.slice(0, 3) + '****' + s.slice(7);
    return s.slice(0, 2) + '*'.repeat(s.length - 4) + s.slice(-2);
}

/**
 * Mask Aadhaar (e.g. 123456789012 -> XXXX-XXXX-9012)
 */
export function maskAadhaar(aadhaar) {
    const digits = String(aadhaar || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length < 4) return 'XXXX';
    return `XXXX-XXXX-${digits.slice(-4)}`;
}

/**
 * Mask Phone if needed or validate Indian 10-digit mobile
 */
export function validateMobile(mobile) {
    const digits = String(mobile || '').replace(/\D/g, '');
    return /^[6-9]\d{9}$/.test(digits);
}

export function validatePAN(pan) {
    if (!pan) return true; // optional unless enforced
    return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(pan).trim().toUpperCase());
}

export function validateAadhaar(aadhaar) {
    if (!aadhaar) return true;
    return /^\d{12}$/.test(String(aadhaar).replace(/\D/g, ''));
}

export function getVaultPassphrase() {
    if (typeof localStorage !== 'undefined') {
        let p = localStorage.getItem(LOCAL_KEY_STORAGE);
        if (!p) {
            // Deterministic workspace key seed combined with browser vault salt; admins can rotate in EMI Settings
            p = 'BIZ_EMI_MASTER_' + (localStorage.getItem('biz_emi_key_ver') || '2026');
            localStorage.setItem(LOCAL_KEY_STORAGE, p);
        }
        return p;
    }
    return 'BIZ_EMI_MASTER_2026';
}

export function setVaultPassphrase(newKey) {
    if (typeof localStorage !== 'undefined' && newKey && String(newKey).trim().length >= 6) {
        localStorage.setItem(LOCAL_KEY_STORAGE, String(newKey).trim());
        return true;
    }
    return false;
}

async function deriveAesKey(passphrase, usage) {
    const enc = new TextEncoder();
    const baseKey = await globalThis.crypto.subtle.importKey(
        'raw',
        enc.encode(passphrase),
        { name: 'PBKDF2' },
        false,
        ['deriveKey']
    );
    return globalThis.crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt: enc.encode(DEFAULT_VAULT_SALT),
            iterations: 50000,
            hash: 'SHA-256'
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        usage
    );
}

function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    if (typeof btoa === 'function') return btoa(bin);
    return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(b64) {
    if (typeof atob === 'function') {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * Encrypt sensitive string using AES-GCM-256 via WebCrypto.
 * Returns structured envelope string `ENC1:<iv_b64>:<cipher_b64>`.
 */
export async function encryptSensitive(plainText, customPassphrase = null) {
    const val = String(plainText ?? '');
    if (!val) return '';
    const pass = customPassphrase || getVaultPassphrase();
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(pass, ['encrypt']);
    const encoded = new TextEncoder().encode(val);
    const cipherBuf = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return `ENC1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

export async function decryptSensitive(envelope, customPassphrase = null) {
    const val = String(envelope ?? '');
    if (!val) return '';
    if (!val.startsWith('ENC1:')) return val;
    const parts = val.split(':');
    if (parts.length !== 3) return '';
    const iv = base64ToBytes(parts[1]);
    const cipherBytes = base64ToBytes(parts[2]);
    const pass = customPassphrase || getVaultPassphrase();
    try {
        const key = await deriveAesKey(pass, ['decrypt']);
        const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
        return new TextDecoder().decode(plainBuf);
    } catch {
        return '[Encrypted - Invalid Vault Key]';
    }
}

/**
 * Role-based Access Helpers (integrates cleanly with existing auth.js localStorage/sessionStorage)
 */
export function getCurrentUserContext() {
    const getVal = (k, fallback = '') => {
        if (typeof window !== 'undefined' && typeof window.authGet === 'function') {
            return window.authGet(k) || fallback;
        }
        if (typeof localStorage !== 'undefined') {
            return localStorage.getItem('auth_' + k) || fallback;
        }
        return fallback;
    };
    const role = (getVal('userRole', 'user') || 'user').toLowerCase();
    return {
        username: getVal('username', 'Staff'),
        email: getVal('userEmail', ''),
        role,
        isAdmin: role === 'admin'
    };
}

export function requireAdminPermission(actionName = 'perform this protected financial action') {
    const ctx = getCurrentUserContext();
    if (!ctx.isAdmin) {
        throw new Error(`Permission Denied: Admin role required to ${actionName}.`);
    }
    return ctx;
}
