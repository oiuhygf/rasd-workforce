import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { X, Check, CheckCircle2, AlertCircle, Info, ChevronRight, ChevronLeft, LoaderCircle, Inbox } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { initials, number } from '../lib/format';

export function Brand({ compact = false, logo }: { compact?: boolean; logo?: string }) {
  return <div className={`brand ${compact ? 'brand-compact' : ''}`}>{logo ? <img className="brand-company-logo" src={logo} alt="شعار الشركة" /> : <span className="brand-mark"><svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M9 29V16h7v13m5 0V9h7v20m5 0V20" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" /><path d="M7 35h28" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></span>}<span><strong>رَصد<span className="brand-dot">.</span></strong>{!compact && <small>إدارة الحضور والأجور</small>}</span></div>;
}
export function Button({ children, variant = 'primary', className = '', loading, icon, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline-green'; loading?: boolean; icon?: ReactNode }) {
  return <button type="button" {...props} disabled={loading || props.disabled} className={`btn btn-${variant} ${className}`} aria-busy={loading || undefined}>{loading ? <LoaderCircle size={17} className="spin" /> : icon}{children}</button>;
}
export function IconButton({ children, label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" {...props} className={`icon-btn ${className}`} aria-label={label} title={label}>{children}</button>;
}
export function Avatar({ name, color = 'green', small = false }: { name: string; color?: string; small?: boolean }) { return <span className={`avatar avatar-${color} ${small ? 'avatar-sm' : ''}`} aria-hidden="true">{initials(name)}</span>; }
export function Badge({ children, variant = 'neutral', dot = true }: { children: ReactNode; variant?: 'success' | 'warning' | 'danger' | 'neutral' | 'blue'; dot?: boolean }) { return <span className={`badge badge-${variant}`}>{dot && <i />}{children}</span>; }
export function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="page-actions">{actions}</div>}</div>;
}
export function CardHeading({ title, subtitle, action, icon }: { title: string; subtitle?: string; action?: ReactNode; icon?: ReactNode }) { return <div className="card-heading"><div className="card-heading-title">{icon}<div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div></div>{action}</div>; }
export function Modal({ title, description, children, onClose, footer, wide = false }: { title: string; description?: string; children: ReactNode; onClose: () => void; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    const focusable = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') || []).filter(element => element.getClientRects().length > 0);
    const timer = setTimeout(() => {
      if (ref.current?.contains(document.activeElement)) return;
      const input = ref.current?.querySelector<HTMLElement>('input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)');
      (input || focusable()[0])?.focus();
    }, 20);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key === 'Tab') { const items = focusable(); const first = items[0]; const last = items[items.length - 1]; if (!ref.current?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
    };
    document.addEventListener('keydown', onKey);
    return () => { clearTimeout(timer); document.removeEventListener('keydown', onKey); document.body.style.overflow = oldOverflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={`modal ${wide ? 'modal-wide' : ''}`}><div className="modal-header"><div><h2>{title}</h2>{description && <p>{description}</p>}</div><IconButton label="إغلاق النافذة" onClick={onClose}><X size={20} /></IconButton></div><div className="modal-body">{children}</div>{footer && <div className="modal-footer">{footer}</div>}</div></div>;
}
export function Field({ label, hint, children, required = false }: { label: string; hint?: string; children: ReactNode; required?: boolean }) { return <label className="field"><span className="field-label">{label}{required && <span className="required">*</span>}</span>{children}{hint && <span className="field-hint">{hint}</span>}</label>; }
export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: ReactNode; icon?: ReactNode }) { return <div className="empty-state"><span className="empty-icon">{icon || <Inbox size={26} />}</span><h3>{title}</h3>{description && <p>{description}</p>}{action}</div>; }
export function Pagination({ page, pageSize, total, onChange }: { page: number; pageSize: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="pagination"><span>عرض <b className="num">{total ? number((page - 1) * pageSize + 1) : 0}–{number(Math.min(page * pageSize, total))}</b> من <b className="num">{number(total)}</b> سجل</span><div><IconButton label="الصفحة السابقة" disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronRight size={17} /></IconButton>{Array.from({ length: Math.min(5, pages) }, (_, i) => { const p = pages <= 5 ? i + 1 : page <= 3 ? i + 1 : page >= pages - 2 ? pages - 4 + i : page - 2 + i; return <button key={p} onClick={() => onChange(p)} className={`pagination-number num ${p === page ? 'active' : ''}`} aria-label={`الصفحة ${p}`} aria-current={p === page ? 'page' : undefined}>{p}</button>; })}<IconButton label="الصفحة التالية" disabled={page >= pages} onClick={() => onChange(page + 1)}><ChevronLeft size={17} /></IconButton></div></div>;
}
export function ToastStack() { const { toasts, dismissToast } = useApp(); return <div className="toast-stack" aria-live="polite">{toasts.map(item => <div key={item.id} className={`toast toast-${item.type}`} role={item.type === 'error' ? 'alert' : 'status'}><span className="toast-icon">{item.type === 'success' ? <CheckCircle2 size={21} /> : item.type === 'error' ? <AlertCircle size={21} /> : <Info size={21} />}</span><div><strong>{item.title}</strong>{item.description && <p>{item.description}</p>}</div><IconButton label="إغلاق الإشعار" onClick={() => dismissToast(item.id)}><X size={16} /></IconButton></div>)}</div>; }
export function InlineError({ message }: { message: string }) { return <div className="inline-error" role="alert"><AlertCircle size={18} /><span>{message}</span></div>; }
export function Checkmark({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) { return <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={onChange} className={`checkmark ${checked ? 'checked' : ''}`}>{checked && <Check size={12} strokeWidth={3} />}</button>; }
