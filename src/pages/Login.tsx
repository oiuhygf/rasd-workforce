import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Eye, EyeOff, HardHat, LockKeyhole, ShieldCheck, UsersRound, KeyRound, Info, WifiOff } from 'lucide-react';
import { CloudCheck } from '../components/CloudCheck';
import { useApp } from '../context/AppContext';
import { errorMessage } from '../lib/api';
import { normalizePin } from '../lib/auth-cache';
import { Brand, Button, Field, IconButton, InlineError } from '../components/UI';

export default function Login() {
  const { login, setupAdmin, authConfig, loginRole, setLoginRole, lockedUser, online } = useApp();
  const [username, setUsername] = useState(''); const [password, setPassword] = useState(''); const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState(''); const [setupCode, setSetupCode] = useState(''); const [show, setShow] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const setup = Boolean(authConfig?.setupRequired);
  const secureDevice = Boolean(window.isSecureContext && globalThis.crypto?.subtle);
  const supervisor = loginRole === 'supervisor' && !setup;
  useEffect(() => { setPassword(''); setConfirmPassword(''); setError(''); setUsername(loginRole === 'admin' ? authConfig?.adminUsername || 'admin' : lockedUser?.role === 'supervisor' ? lockedUser.username : authConfig?.supervisors?.[0]?.username || ''); }, [loginRole, authConfig?.adminUsername, authConfig?.supervisors?.length, lockedUser?.id]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (setup) { if (password !== confirmPassword) throw new Error('كلمتا المرور غير متطابقتين.'); await setupAdmin({ name, username, password, setupCode: setupCode.trim() }); }
      else { if (supervisor && !/^\d{4}$/.test(normalizePin(password))) throw new Error('أدخل رمز المشرف المكوّن من ٤ أرقام.'); await login(username, password); }
    } catch (error) { setError(errorMessage(error)); } finally { setBusy(false); }
  };
  const profiles = Array.isArray(authConfig?.supervisors) ? authConfig.supervisors : [];
  return <div className="login-page"><section className="login-story"><Brand logo={authConfig?.companyLogo} /><span className="login-kicker"><i />دخول خاص لكل مسؤول ومشرف</span><h1>كلّ ساعة محسوبة.<br />كلّ جهد <em>محفوظ.</em></h1><p>صلاحيات واضحة من الميدان إلى كشف الأجور. حساب المدير بكلمة مرور خاصة، ولكل مشرف رمز دخول مستقل.</p><div className="login-building-art"><div /><div /><div /><div /><div /><span><Check size={17} />بياناتك خلف باب آمن</span></div><div className="login-features"><span><CloudCheck size={18} />عمل ميداني دون اتصال</span><span><ShieldCheck size={18} />بيانات محلية مشفّرة</span><span><UsersRound size={18} />صلاحيات لكل دور</span></div><footer>رَصد — لفرق تعمل بثقة.</footer></section>
    <section className="login-form-section"><div className={`login-form-container ${setup ? 'setup-form-container' : ''}`}>
      {authConfig?.companyLogo ? <img className="login-company-logo" src={authConfig.companyLogo} alt="شعار الشركة" /> : <span className="login-lock">{setup ? <KeyRound size={25} /> : supervisor ? <HardHat size={25} /> : <LockKeyhole size={25} />}</span>}
      <h2>{setup ? 'تأمين حساب المدير' : lockedUser ? 'افتح حسابك بأمان' : 'مرحباً بعودتك'}</h2>
      <p>{setup ? 'أنشئ كلمة مرور خاصة لمسؤول الرواتب قبل فتح أي بيانات.' : authConfig?.companyName || 'سجّل الدخول لمتابعة إدارة فرقك ومواقعك.'}</p>
      {!setup && <div className="login-role-toggle" role="tablist"><button type="button" role="tab" aria-selected={!supervisor} className={!supervisor ? 'active' : ''} onClick={() => setLoginRole('admin')}><ShieldCheck size={17} />المدير / الرواتب</button><button type="button" role="tab" aria-selected={supervisor} className={supervisor ? 'active' : ''} onClick={() => setLoginRole('supervisor')}><HardHat size={17} />مشرف موقع</button></div>}
      {!online && <div className="login-offline-hint"><WifiOff size={15} />الدخول المحلي متاح للحساب المفعّل سابقاً على هذا الجهاز.</div>}
      {!secureDevice && <div className="notice notice-amber"><Info size={17} /><p>يلزم فتح التطبيق عبر HTTPS، أو localhost على جهاز الخادم، لحماية بيانات الدخول والتخزين المحلي المشفّر.</p></div>}
      <form onSubmit={event => void submit(event)} className="form-stack">{error && <InlineError message={error} />}
        {setup && <><div className="notice notice-blue setup-code-notice"><Info size={17} /><p>رمز التهيئة موجود في نافذة تشغيل الخادم وفي ملف <bdi>data/first-run-setup.txt</bdi>. يُستخدم مرة واحدة، وليس كلمة مرور الدخول.</p></div><Field label="رمز التهيئة الأولية" required><input className="input" dir="ltr" autoComplete="off" value={setupCode} onChange={event => setSetupCode(event.target.value)} required minLength={12} placeholder="SETUP_CODE" /></Field><Field label="اسم مسؤول الرواتب" required><input className="input" value={name} onChange={event => setName(event.target.value)} required minLength={3} maxLength={150} placeholder="الاسم الكامل" /></Field></>}
        {supervisor ? <Field label="حساب المشرف" required><select className="input" value={username} onChange={event => setUsername(event.target.value)} required aria-label="حساب المشرف"><option value="">اختر حسابك</option>{profiles.map(profile => <option key={profile.id} value={profile.username}>{profile.name}</option>)}{!online && lockedUser?.role === 'supervisor' && !profiles.some(profile => profile.id === lockedUser.id) && <option value={lockedUser.username}>{lockedUser.name}</option>}</select></Field> : <Field label="اسم المستخدم" required><input className="input" aria-label="اسم المستخدم" autoComplete="username" dir="ltr" value={username} onChange={event => setUsername(event.target.value)} required pattern="[A-Za-z0-9_.\-]{3,50}" maxLength={50} /></Field>}
        <Field label={supervisor ? 'رمز الدخول — ٤ أرقام' : setup ? 'كلمة مرور المدير الجديدة' : 'كلمة المرور'} required hint={setup ? '١٢ حرفاً على الأقل. اختر كلمة مرور خاصة ولا تستخدم كلمة العرض القديمة.' : supervisor ? 'الرمز الذي عيّنه المدير لحسابك فقط.' : undefined}><div className={`password-field ${supervisor ? 'supervisor-pin-field' : ''}`}><input className="input" type={show ? 'text' : 'password'} autoComplete={setup ? 'new-password' : 'current-password'} dir="ltr" inputMode={supervisor ? 'numeric' : undefined} value={password} onChange={event => setPassword(supervisor ? normalizePin(event.target.value).replace(/\D/g, '').slice(0, 4) : event.target.value)} required minLength={supervisor ? 4 : 12} maxLength={supervisor ? 4 : 128} placeholder={supervisor ? '••••' : 'أدخل كلمة المرور'} aria-label={supervisor ? 'رمز الدخول — ٤ أرقام' : setup ? 'كلمة مرور المدير الجديدة' : 'كلمة المرور'} /><IconButton label={show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} onClick={() => setShow(!show)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</IconButton></div></Field>
        {setup && <Field label="تأكيد كلمة المرور" required><input className="input" type="password" dir="ltr" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} required minLength={12} maxLength={128} /></Field>}
        {supervisor && !profiles.length && online && <div className="notice notice-amber"><Info size={17} /><p>لم تُفعّل رموز المشرفين بعد. يلزم دخول المدير وتعيين رمز لكل مشرف من الإعدادات.</p></div>}
        <Button type="submit" loading={busy} className="full-width" disabled={!secureDevice || (supervisor && !username)} icon={<ArrowLeft size={17} />}>{setup ? 'حفظ كلمة المرور وفتح الإدارة' : supervisor ? 'دخول المشرف' : 'تسجيل الدخول'}</Button>
      </form>
      <div className="login-security"><ShieldCheck size={15} />لا يوجد دخول تلقائي أو تبديل إلى حساب المدير دون كلمة مرور.</div>
    </div><footer>رمز المشرف يُعاد تعيينه من المدير. احفظ بيانات الدخول في مكان آمن.</footer></section>
  </div>;
}
