import { database } from './offline';
import type { Session, User } from '../types';

export interface EncryptedPacket { encrypted: true; user: User; instanceId: string; credentialVersion: number; iv: string; ciphertext: string }
interface OfflineProfile { user: User; instanceId: string; salt: string; verifier: string; cachedAt: number; failedAttempts: number; lockedUntil: number }
let unlocked: { identity: string; key: CryptoKey } | null = null;
const encoder = new TextEncoder();
const identity = (user: User, instanceId?: string) => `${instanceId || 'legacy'}:${user.id}:${user.role}:${user.credentialVersion || 1}`;
function base64(value: Uint8Array) { let text = ''; for (let i = 0; i < value.length; i += 16384) text += String.fromCharCode(...value.subarray(i, i + 16384)); return btoa(text); }
function bytes(value: string) { return Uint8Array.from(atob(value), character => character.charCodeAt(0)); }
export const normalizePin = (value: string) => value.trim().replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0));
async function derive(secret: string, salt: string) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const result = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: bytes(salt), iterations: 210000, hash: 'SHA-256' }, base, 512));
  const key = await crypto.subtle.importKey('raw', result.slice(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const verifier = base64(new Uint8Array(await crypto.subtle.digest('SHA-256', result.slice(32))));
  return { key, verifier };
}
export async function activateOfflineAccess(session: Session, password: string) {
  const db = await database(); const old = await db.get('meta', 'offlineProfile') as OfflineProfile | undefined;
  const same = old && identity(old.user, old.instanceId) === identity(session.user, session.instanceId);
  const salt = same ? old.salt : base64(crypto.getRandomValues(new Uint8Array(16)));
  const derived = await derive(session.user.role === 'supervisor' ? normalizePin(password) : password, salt);
  unlocked = { identity: identity(session.user, session.instanceId), key: derived.key };
  const profile: OfflineProfile = { user: session.user, instanceId: session.instanceId || 'legacy', salt, verifier: derived.verifier, cachedAt: Date.now(), failedAttempts: 0, lockedUntil: 0 };
  await db.put('meta', profile, 'offlineProfile');
  if (!same) await db.clear('archiveCache');
}
export async function unlockOffline(username: string, password: string) {
  const db = await database(); const profile = await db.get('meta', 'offlineProfile') as OfflineProfile | undefined;
  if (!profile || profile.user.username !== username || Date.now() - profile.cachedAt > 7 * 86400000) throw new Error('يلزم الدخول بهذا الحساب أثناء الاتصال مرة واحدة على الأقل لتفعيل العمل دون اتصال على هذا الجهاز.');
  if (profile.lockedUntil > Date.now()) throw new Error('تم قفل الدخول المحلي مؤقتاً. حاول بعد ١٥ دقيقة.');
  const derived = await derive(profile.user.role === 'supervisor' ? normalizePin(password) : password, profile.salt);
  if (derived.verifier !== profile.verifier) {
    const attempts = profile.failedAttempts + 1;
    await db.put('meta', { ...profile, failedAttempts: attempts >= 5 ? 0 : attempts, lockedUntil: attempts >= 5 ? Date.now() + 15 * 60 * 1000 : 0 }, 'offlineProfile');
    throw new Error(profile.user.role === 'supervisor' ? 'رمز الدخول غير صحيح.' : 'كلمة المرور غير صحيحة.');
  }
  unlocked = { identity: identity(profile.user, profile.instanceId), key: derived.key };
  await db.put('meta', { ...profile, failedAttempts: 0, lockedUntil: 0 }, 'offlineProfile');
  return profile;
}
export function forgetUnlockedKey() { unlocked = null; }
export async function clearOfflineAccess() { forgetUnlockedKey(); const db = await database(); await db.delete('meta', 'offlineProfile'); await db.clear('archiveCache'); }
export async function encryptPrivate<T>(value: T, session: Session, purpose = 'snapshot'): Promise<EncryptedPacket> {
  const id = identity(session.user, session.instanceId);
  if (!unlocked || unlocked.identity !== id) throw new Error('الجهاز مقفل. أدخل كلمة المرور أو الرمز لفتح البيانات.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${id}:${purpose}`) }, unlocked.key, encoder.encode(JSON.stringify(value)));
  return { encrypted: true, user: session.user, instanceId: session.instanceId || 'legacy', credentialVersion: session.user.credentialVersion || 1, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)) };
}
export async function decryptPrivate<T>(packet: EncryptedPacket, purpose = 'snapshot'): Promise<T | undefined> {
  const id = identity(packet.user, packet.instanceId);
  if (!unlocked || unlocked.identity !== id) return undefined;
  try {
    const result = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(packet.iv), additionalData: encoder.encode(`${id}:${purpose}`) }, unlocked.key, bytes(packet.ciphertext));
    return JSON.parse(new TextDecoder().decode(result)) as T;
  } catch { return undefined; }
}
