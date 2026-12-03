import { openDB, type DBSchema } from 'idb';
import type { Bootstrap, Draft, QueuedTransaction, Session } from '../types';
import { encryptPrivate, decryptPrivate, type EncryptedPacket } from './auth-cache';

interface RasdDatabase extends DBSchema {
  meta: { key: string; value: unknown };
  snapshot: { key: string; value: EncryptedPacket };
  archiveCache: { key: string; value: { userId: string; packet: EncryptedPacket } };
  queue: { key: string; value: QueuedTransaction; indexes: { 'by-user': string } };
  drafts: { key: string; value: Draft };
}
let dbPromise: ReturnType<typeof openDB<RasdDatabase>> | undefined;
export function database() {
  return dbPromise ||= openDB<RasdDatabase>('rasd-workforce-v1', 2, { upgrade(db, oldVersion, _newVersion, transaction) {
    if (oldVersion < 1) {
      db.createObjectStore('meta'); db.createObjectStore('snapshot');
      const queue = db.createObjectStore('queue', { keyPath: 'id' }); queue.createIndex('by-user', 'userId');
      db.createObjectStore('drafts', { keyPath: 'key' });
    }
    if (oldVersion < 2) {
      db.createObjectStore('archiveCache');
      transaction.objectStore('snapshot').clear(); transaction.objectStore('meta').delete('session');
    }
  } });
}
export async function persistSession(session: Session, replaceIdentity = true) {
  const tx = (await database()).transaction(['meta', 'snapshot'], 'readwrite');
  const previous = await tx.objectStore('meta').get('session') as Session | undefined;
  const sameIdentity = previous?.user.id === session.user.id && previous.user.role === session.user.role && previous.instanceId === session.instanceId && previous.user.credentialVersion === session.user.credentialVersion;
  if (!replaceIdentity && !sameIdentity) { await tx.done; return; }
  if (previous && !sameIdentity) await tx.objectStore('snapshot').clear();
  await tx.objectStore('meta').put({ ...session, cachedAt: Date.now() }, 'session');
  await tx.done;
}
export async function cachedSession() {
  const session = await (await database()).get('meta', 'session') as Session | undefined;
  return session && Date.now() - (session.cachedAt || 0) < 7 * 86400000 ? session : undefined;
}
export async function clearSession() {
  const tx = (await database()).transaction(['meta', 'snapshot'], 'readwrite');
  await tx.objectStore('meta').delete('session'); await tx.objectStore('snapshot').clear(); await tx.done;
}
export async function cacheBootstrap(data: Bootstrap) {
  const packet = await encryptPrivate(data, data);
  const tx = (await database()).transaction(['meta', 'snapshot'], 'readwrite');
  const current = await tx.objectStore('meta').get('session') as Session | undefined;
  if (current?.user.id === data.user.id && current.user.role === data.user.role && current.instanceId === data.instanceId && current.user.credentialVersion === data.user.credentialVersion) await tx.objectStore('snapshot').put(packet, 'current');
  const profile = await tx.objectStore('meta').get('offlineProfile') as { user?: Bootstrap['user']; [key: string]: unknown } | undefined;
  if (profile?.user?.id === data.user.id && profile.user.credentialVersion === data.user.credentialVersion) await tx.objectStore('meta').put({ ...profile, user: data.user }, 'offlineProfile');
  await tx.done;
}
export async function cachedBootstrap(userId: string) { const packet = await (await database()).get('snapshot', 'current'); return packet?.user.id === userId ? decryptPrivate<Bootstrap>(packet) : undefined; }
export const draftKey = (userId: string, siteId: string, date: string) => `${userId}:${siteId}:${date}`;
export async function getDraft(key: string) { return (await database()).get('drafts', key); }
export async function saveDraft(draft: Draft) { await (await database()).put('drafts', draft); }
export async function deleteDraft(key: string) { await (await database()).delete('drafts', key); }
export async function getQueue(userId: string) { return (await (await database()).getAllFromIndex('queue', 'by-user', userId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
export async function queueSubmission(item: QueuedTransaction, draft: Draft) {
  const tx = (await database()).transaction(['queue', 'drafts'], 'readwrite');
  await tx.objectStore('queue').put(item); await tx.objectStore('drafts').put(draft); await tx.done;
  broadcast({ type: 'QUEUE_CHANGED' });
}
export async function removeQueued(id: string, options: { draft?: Draft; deleteDraftKey?: string } = {}) {
  const tx = (await database()).transaction(['queue', 'drafts'], 'readwrite');
  await tx.objectStore('queue').delete(id);
  if (options.draft) await tx.objectStore('drafts').put(options.draft);
  if (options.deleteDraftKey) await tx.objectStore('drafts').delete(options.deleteDraftKey);
  await tx.done; broadcast({ type: 'QUEUE_CHANGED' });
}
export async function retryQueued(id: string) { const db = await database(); const item = await db.get('queue', id); if (item) await db.put('queue', { ...item, status: 'queued', error: undefined }); }
export async function lastSyncTime() { return (await database()).get('meta', 'lastSync') as Promise<string | undefined>; }
function broadcast(message: object) { if (typeof BroadcastChannel !== 'undefined') { const channel = new BroadcastChannel('rasd-sync'); channel.postMessage(message); channel.close(); } }

export async function registerBackgroundSync() {
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready;
      const sync = (registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync;
      await sync?.register('rasd-attendance-sync');
    }
  } catch { /* A foreground sync remains available when Background Sync is unsupported. */ }
}

export interface SyncResult { synced: number; conflicts: number; offline: boolean; authRequired?: boolean; busy?: boolean }
export async function syncQueuedTransactions(userId?: string): Promise<SyncResult> {
  const db = await database();
  const session = await db.get('meta', 'session') as Session | undefined;
  const actorId = userId || session?.user.id;
  const result: SyncResult = { synced: 0, conflicts: 0, offline: false };
  if (!actorId || session?.user.id !== actorId) return result;
  const owner = crypto.randomUUID();
  const lock = db.transaction('meta', 'readwrite');
  const activeLock = await lock.store.get('syncLock') as { owner: string; until: number } | undefined;
  if (activeLock && activeLock.until > Date.now()) { await lock.done; return { ...result, busy: true }; }
  await lock.store.put({ owner, until: Date.now() + 60_000 }, 'syncLock');
  await lock.done;
  try {
    const queue = await getQueue(actorId);
    for (const item of queue) {
      if (item.status === 'conflict') { result.conflicts++; continue; }
      const current = await db.get('meta', 'session') as Session | undefined;
      if (current?.user.id !== actorId) break;
      await db.put('meta', { owner, until: Date.now() + 60_000 }, 'syncLock');
      let response: Response;
      try {
        response = await fetch('/api/attendance', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item.payload), signal: AbortSignal.timeout(20_000) });
      } catch {
        await db.put('queue', { ...item, attempts: item.attempts + 1 });
        result.offline = true;
        break;
      }
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) { result.authRequired = true; break; }
      if (response.status >= 500 || response.status === 429) { result.offline = true; break; }
      if (!response.ok) {
        await db.put('queue', { ...item, status: 'conflict', attempts: item.attempts + 1, error: data.error || 'تعذّرت مزامنة السجل. يرجى مراجعته.', errorCode: data.code });
        result.conflicts++;
        continue;
      }
      const tx = db.transaction(['queue', 'drafts'], 'readwrite');
      await tx.objectStore('queue').delete(item.id);
      const key = draftKey(actorId, item.payload.siteId, item.payload.date);
      const draft = await tx.objectStore('drafts').get(key);
      if (draft?.queuedId === item.id) await tx.objectStore('drafts').put({ ...draft, expectedRevision: data.revision, queuedId: undefined, savedStatus: 'pending' });
      await tx.done;
      result.synced++;
    }
    if (!result.offline && !result.authRequired && (!result.conflicts || result.synced > 0)) await db.put('meta', new Date().toISOString(), 'lastSync');
  } finally {
    const release = db.transaction('meta', 'readwrite');
    const current = await release.store.get('syncLock') as { owner: string } | undefined;
    if (current?.owner === owner) await release.store.delete('syncLock');
    await release.done;
    broadcast({ type: 'SYNC_FINISHED', ...result });
  }
  return result;
}
