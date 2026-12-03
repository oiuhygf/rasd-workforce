import { useRef, useState, type FormEvent } from 'react';
import { Banknote, Info, LockKeyhole, ShieldCheck } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, ApiError, errorMessage } from '../lib/api';
import { money } from '../lib/format';
import { paymentMethods } from '../lib/payment-format';
import { forgetPayment, rememberPayment, type PaymentIntent } from '../lib/payment-intent';
import { Button, Field, InlineError, Modal } from './UI';
import type { PaymentMethod, PayrollPayment } from '../types';

export function PaymentDialog({ intent, resume = false, onClose, onSaved }: { intent: PaymentIntent; resume?: boolean; onClose: () => void; onSaved: (payment: PayrollPayment) => void }) {
  const { data, session, online, toast } = useApp();
  const [form, setForm] = useState(intent.payload);
  const [amounts, setAmounts] = useState(Object.fromEntries(intent.payload.items.map(item => [item.workerId, String(item.amount)])));
  const [password, setPassword] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [frozen, setFrozen] = useState(resume);
  const posting = useRef(false); const submitted = useRef<PaymentIntent | undefined>(resume ? intent : undefined);
  if (!session || !data) return null;
  const finish = async (payment: PayrollPayment) => { try { await forgetPayment(session, intent.payload.transactionId); } catch {} onSaved(payment); };
  const close = async () => {
    if (posting.current) return;
    if (!submitted.current) { onClose(); return; }
    posting.current = true; setBusy(true);
    try { const found = await api<PayrollPayment>(`/payroll/transactions/${intent.payload.transactionId}`, { signal: AbortSignal.timeout(10_000) }); await finish(found); }
    catch (error) {
      if (error instanceof ApiError && error.status === 404) { await forgetPayment(session, intent.payload.transactionId); onClose(); }
      else { toast('تعذّر تأكيد نتيجة الطلب', 'info', 'احتُفظ بمعرّف الطلب مشفّراً على هذا الجهاز. تحقّق منه قبل تسجيل صرف آخر.'); onClose(); }
    } finally { posting.current = false; setBusy(false); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (posting.current || !online) return;
    const items = intent.rows.map(row => ({ workerId: row.workerId, amount: Number(amounts[row.workerId]) }));
    if (!submitted.current && items.some(item => !Number.isFinite(item.amount) || item.amount <= 0 || Math.abs(item.amount * 100 - Math.round(item.amount * 100)) > 0.001 || item.amount > (intent.rows.find(row => row.workerId === item.workerId)?.balance || 0))) { setError('تحقق من مبلغ كل عامل؛ يجب أن يكون أكبر من صفر، وألا يتجاوز المتبقي، وبمنزلتين عشريتين كحد أقصى.'); return; }
    posting.current = true; setBusy(true); setError('');
    try {
      if (submitted.current) {
        try { const found = await api<PayrollPayment>(`/payroll/transactions/${intent.payload.transactionId}`, { signal: AbortSignal.timeout(10_000) }); await finish(found); return; }
        catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; }
      }
      const saved = submitted.current || { ...intent, payload: { ...form, items } };
      await rememberPayment(session, saved); submitted.current = saved; setFrozen(true);
      const payment = await api<PayrollPayment>('/payroll/payments', { method: 'POST', body: JSON.stringify({ ...saved.payload, confirmationPassword: password }), signal: AbortSignal.timeout(20_000) });
      await finish(payment);
    } catch (error) { setError(errorMessage(error)); }
    finally { posting.current = false; setBusy(false); }
  };
  const totalMinor = intent.rows.reduce((sum, row) => sum + (Number.isFinite(Number(amounts[row.workerId])) ? Math.round(Number(amounts[row.workerId]) * 100) : 0), 0);
  return <Modal wide title="تسجيل صرف رواتب" description={`${intent.siteName} · ${form.start} إلى ${form.end} · ${intent.rows.length} عامل`} onClose={() => void close()} footer={<><Button variant="secondary" disabled={busy} onClick={() => void close()}>{frozen ? 'التحقق وإغلاق النافذة' : 'إلغاء'}</Button><span className="footer-spacer" /><Button type="submit" form="payment-entry-form" loading={busy} disabled={!online} icon={<ShieldCheck size={17} />}>{frozen ? 'إعادة محاولة الطلب نفسه' : 'تأكيد تسجيل الصرف'}</Button></>}>
    <form id="payment-entry-form" className="payment-form" onSubmit={event => void submit(event)}>
      <div className="notice notice-blue"><Info size={18} /><p>سجّل هنا المبلغ الذي تم تسليمه فعلياً أو تحويله. هذه العملية محاسبية فقط، ولا تُجري تحويلاً مصرفياً أو دفعاً إلكترونياً.</p></div>
      <div className="payment-form-fields"><Field label="تاريخ الصرف" required><input className="input date-input" type="date" required max={data.today} value={form.paymentDate} disabled={frozen || busy} onChange={event => setForm({ ...form, paymentDate: event.target.value })} aria-label="تاريخ صرف الرواتب" /></Field><Field label="طريقة الصرف" required><select className="input" value={form.method} disabled={frozen || busy} onChange={event => setForm({ ...form, method: event.target.value as PaymentMethod })} aria-label="طريقة صرف الرواتب">{Object.entries(paymentMethods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label="المرجع / رقم الحوالة" hint="اختياري"><input className="input" value={form.reference} maxLength={150} disabled={frozen || busy} onChange={event => setForm({ ...form, reference: event.target.value })} aria-label="مرجع الصرف" placeholder="رقم حوالة أو مرجع داخلي" /></Field></div>
      <div className="table-scroll payment-amounts-scroll"><table className="data-table payment-amounts-table"><thead><tr><th>العامل</th><th>المتبقي قبل الصرف</th><th>المبلغ المصروف — د.ع</th><th>المتبقي بعده</th></tr></thead><tbody>{intent.rows.map(row => <tr key={row.workerId}><td><strong>{row.name}</strong><small className="payment-worker-code num">{row.code}</small></td><td className="num">{money(row.balance)}</td><td><input className="input num payment-amount-input" type="number" inputMode="decimal" min="0.01" max={row.balance} step="0.01" required value={amounts[row.workerId]} disabled={frozen || busy} onChange={event => setAmounts({ ...amounts, [row.workerId]: event.target.value })} aria-label={`مبلغ صرف ${row.name}`} /></td><td className="num">{money(Math.max(0, Math.round((row.balance - (Number(amounts[row.workerId]) || 0)) * 100) / 100))}</td></tr>)}</tbody></table></div>
      <div className="payment-form-total"><span><Banknote size={20} />إجمالي هذا السند</span><strong><bdi className="num">{money(totalMinor / 100)}</bdi><small> د.ع</small></strong></div>
      <Field label="ملاحظات الصرف" hint="اختياري — تُحفظ في السند ولا تُعدّل لاحقاً"><textarea className="input" rows={2} value={form.note} maxLength={1000} disabled={frozen || busy} onChange={event => setForm({ ...form, note: event.target.value })} aria-label="ملاحظات الصرف" placeholder="أي توضيح متعلق بهذه الدفعة..." /></Field>
      {frozen && <div className="notice notice-amber payment-frozen-notice"><LockKeyhole size={18} /><div><strong>هذا الطلب محفوظ للتحقق دون تكرار</strong><p>أعد المحاولة بالمعرّف نفسه، أو اضغط «التحقق وإغلاق النافذة» قبل تغيير البيانات. لن يُرسل أي صرف تلقائياً في الخلفية.</p><bdi className="payment-request-id num">{intent.payload.transactionId}</bdi></div></div>}
      <Field label="كلمة مرور المدير لتأكيد الصرف" required hint="لا تُحفظ كلمة المرور ضمن الطلب المحلي أو السند"><input className="input" type="password" autoComplete="current-password" value={password} required maxLength={256} disabled={busy} onChange={event => setPassword(event.target.value)} aria-label="كلمة مرور تأكيد الصرف" /></Field>
      {error && <InlineError message={error} />}
    </form>
  </Modal>;
}
