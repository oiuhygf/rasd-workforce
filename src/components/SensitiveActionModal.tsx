import { useState, type ReactNode } from 'react';
import { LockKeyhole, AlertTriangle } from 'lucide-react';
import { Button, Field, InlineError, Modal } from './UI';
import { errorMessage } from '../lib/api';

export function SensitiveActionModal({ title, description, children, actionLabel = 'تأكيد العملية', danger = false, onClose, onConfirm }: { title: string; description?: string; children?: ReactNode; actionLabel?: string; danger?: boolean; onClose: () => void; onConfirm: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async () => { if (!password) { setError('أدخل كلمة مرور المدير لتأكيد العملية.'); return; } setBusy(true); setError(''); try { await onConfirm(password); onClose(); } catch (error) { setError(errorMessage(error)); } finally { setBusy(false); } };
  return <Modal title={title} description={description} onClose={() => !busy && onClose()} footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>إلغاء</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} icon={danger ? <AlertTriangle size={16} /> : <LockKeyhole size={16} />} onClick={() => void submit()}>{actionLabel}</Button></>}><div className="sensitive-action-body">{children}{error && <InlineError message={error} />}<Field label="كلمة مرور المدير لتأكيد العملية" required><input className="input" type="password" autoComplete="current-password" dir="ltr" value={password} onChange={event => setPassword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void submit(); }} autoFocus aria-label="كلمة مرور تأكيد العملية" /></Field><p className="sensitive-action-note"><LockKeyhole size={13} />لن تُحفظ كلمة المرور داخل بيانات العملية أو سجل النشاط.</p></div></Modal>;
}
