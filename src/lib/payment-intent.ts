import { database } from './offline';
import { decryptPrivate, encryptPrivate, type EncryptedPacket } from './auth-cache';
import type { PaymentBalanceRow, PaymentInput, Session } from '../types';

export interface PaymentIntent { payload: PaymentInput; rows: PaymentBalanceRow[]; siteName: string; createdAt: string }
interface StoredIntent { transactionId: string; packet: EncryptedPacket }
export interface PendingPayment { transactionId: string; intent?: PaymentIntent }
const key = (session: Session) => `paymentIntent:${session.instanceId}:${session.user.id}`;
export async function pendingPayment(session: Session): Promise<PendingPayment | undefined> {
  const saved = await (await database()).get('meta', key(session)) as StoredIntent | undefined;
  if (!saved) return;
  return { transactionId: saved.transactionId, intent: await decryptPrivate<PaymentIntent>(saved.packet, `payment-intent:${saved.transactionId}`) };
}
export async function rememberPayment(session: Session, intent: PaymentIntent) {
  const transactionId = intent.payload.transactionId;
  const packet = await encryptPrivate(intent, session, `payment-intent:${transactionId}`);
  const tx = (await database()).transaction('meta', 'readwrite');
  const prior = await tx.store.get(key(session)) as StoredIntent | undefined;
  if (prior && prior.transactionId !== transactionId) { await tx.done; throw new Error('يوجد طلب صرف سابق يحتاج إلى التحقق. افتح سجل الصرف قبل إنشاء طلب جديد.'); }
  await tx.store.put({ transactionId, packet }, key(session)); await tx.done;
}
export async function forgetPayment(session: Session, transactionId: string) {
  const tx = (await database()).transaction('meta', 'readwrite');
  const prior = await tx.store.get(key(session)) as StoredIntent | undefined;
  if (prior?.transactionId === transactionId) await tx.store.delete(key(session));
  await tx.done;
}
