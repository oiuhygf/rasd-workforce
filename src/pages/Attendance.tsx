import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CalendarDays, Copy, Search, Plus, Minus, Trash2, UsersRound, Clock3, Save, Send, ChevronDown, ShieldCheck, LockKeyhole, CheckCircle2, CloudOff, Info, RotateCcw, AlertTriangle, ClipboardPenLine, ArrowLeft, LoaderCircle, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Avatar, Badge, Button, CardHeading, EmptyState, Field, IconButton, InlineError, Modal, PageHeader } from '../components/UI';
import { draftKey, getDraft, queueSubmission, registerBackgroundSync, removeQueued, saveDraft } from '../lib/offline';
import { dateLabel, fullDate, number, searchWorkers, shiftDate, statusLabels } from '../lib/format';
import { api, errorMessage } from '../lib/api';
import type { DailyLog, Entry, LogStatus, Worker } from '../types';
import { draftEntries, payloadEntries } from '../lib/attendance-entry';

export default function Attendance() {
  const { data, session, route, online, queue, syncing, syncNow, refresh, refreshQueue, navigate, toast } = useApp();
  const [siteId, setSiteId] = useState((route.siteId && data?.sites.some(site => site.id === route.siteId) ? route.siteId : data?.sites.find(site => site.active)?.id) || '');
  const [date, setDate] = useState(route.date || data?.today || '');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [revision, setRevision] = useState(0);
  const [note, setNote] = useState('');
  const [recordedAt, setRecordedAt] = useState(new Date().toISOString());
  const [expandedEntries, setExpandedEntries] = useState(new Set<string>());
  const [archivedDraft, setArchivedDraft] = useState(false);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const [withinQuery, setWithinQuery] = useState('');
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [editApproved, setEditApproved] = useState(false);
  const [confirm, setConfirm] = useState<'copy' | 'reset' | 'resolve' | null>(null);
  const [error, setError] = useState('');
  const [remoteLog, setRemoteLog] = useState<DailyLog>();
  const [scopeLoading, setScopeLoading] = useState(false);
  const [loadedStatus, setLoadedStatus] = useState<LogStatus | 'draft'>('draft');
  const inputRef = useRef<HTMLInputElement>(null);
  const loadedKey = useRef('');
  const dirtyRef = useRef(false);
  const handledWorker = useRef('');
  dirtyRef.current = dirty;
  const key = draftKey(session?.user.id || '', siteId, date);
  const cachedLog = data?.logs.find(log => log.siteId === siteId && log.date === date);
  const scopedRemote = remoteLog?.siteId === siteId && remoteLog.date === date ? remoteLog : undefined;
  const serverLog = scopedRemote && (!cachedLog || scopedRemote.revision >= cachedLog.revision) ? scopedRemote : cachedLog;
  const queued = queue.find(item => item.payload.siteId === siteId && item.payload.date === date);
  const isAdmin = session?.user.role === 'admin';
  const approved = serverLog?.status === 'approved' || (!serverLog && loadedStatus === 'approved');
  const hasSavedLog = Boolean(serverLog) || revision > 0;
  const archived = Boolean(serverLog?.archived || archivedDraft);
  const paymentLocked = Boolean(serverLog?.paymentLocked);
  const readOnly = archived || paymentLocked || scopeLoading || Boolean(queued) || Boolean(approved && (!isAdmin || !editApproved));
  const canEditDay = !readOnly && (isAdmin || (date === data?.today && session?.user.allowDailyOverrides !== false));
  const workersMap = useMemo(() => {
    const map = new Map(data?.workers.map(worker => [worker.id, worker]) || []);
    for (const entry of entries) if (!map.has(entry.workerId) && entry.workerName) map.set(entry.workerId, { id: entry.workerId, code: entry.workerCode || entry.workerId, name: entry.workerName, trade: entry.tradeSnapshot || 'عامل', active: false });
    return map;
  }, [data?.workers, entries]);
  const selectedIds = useMemo(() => new Set(entries.map(entry => entry.workerId)), [entries]);
  const results = useMemo(() => searchWorkers(data?.workers || [], query, selectedIds, 7), [data?.workers, query, selectedIds]);
  const totalHours = entries.reduce((sum, entry) => sum + (Number.isFinite(entry.hours) ? entry.hours : 0), 0);
  const visibleEntries = entries.filter(entry => { const worker = workersMap.get(entry.workerId); return !withinQuery || worker?.name.includes(withinQuery) || worker?.code.toLowerCase().includes(withinQuery.toLowerCase()); });
  const site = data?.sites.find(item => item.id === siteId);

  useEffect(() => {
    if (route.siteId && data?.sites.some(site => site.id === route.siteId)) setSiteId(route.siteId);
    if (route.date) setDate(route.date);
  }, [route.siteId, route.date]);
  useEffect(() => {
    if (!online || !session || !siteId || !date || cachedLog) { setScopeLoading(false); return; }
    let cancelled = false; setScopeLoading(true);
    void api<DailyLog[]>(`/logs?from=${date}&to=${date}`, { signal: AbortSignal.timeout(10_000) }).then(async logs => {
      if (cancelled) return;
      const found = logs.find(log => log.siteId === siteId); setRemoteLog(found);
      const local = await getDraft(key);
      if (found && (!local || (local.savedStatus !== 'draft' && !local.queuedId))) {
        await saveDraft({ key, userId: session.user.id, siteId, date, entries: draftEntries(found.entries), expectedRevision: found.revision, note: found.note, updatedAt: new Date().toISOString(), savedStatus: found.status, archived: found.archived, recordedAt: found.submittedAt });
      }
    }).catch(error => { if (!cancelled) setError(errorMessage(error)); }).finally(() => { if (!cancelled) setScopeLoading(false); });
    return () => { cancelled = true; };
  }, [key, online, queue.length, cachedLog?.revision]);
  useEffect(() => {
    if (!session || !siteId || !date) return;
    if (loadedKey.current === key && dirtyRef.current) return;
    let cancelled = false;
    if (loadedKey.current !== key) setReady(false);
    void getDraft(key).then(draft => {
      if (cancelled) return;
      const useDraft = draft && (draft.savedStatus === 'draft' || draft.queuedId || !serverLog);
      setEntries(draftEntries(useDraft ? draft.entries : serverLog?.entries || []));
      setRecordedAt(useDraft ? draft.recordedAt || draft.updatedAt : serverLog?.submittedAt || new Date().toISOString());
      setArchivedDraft(Boolean(serverLog?.archived || (useDraft && draft.archived)));
      setRevision(useDraft ? draft.expectedRevision : serverLog?.revision || 0);
      setNote(useDraft ? draft.note : serverLog?.note || '');
      setEditApproved(Boolean(useDraft && draft.savedStatus === 'draft' && isAdmin && serverLog?.status === 'approved'));
      setLoadedStatus(serverLog?.status || (draft && ['pending', 'approved', 'rejected'].includes(draft.savedStatus || '') ? draft.savedStatus as LogStatus : 'draft'));
      setDirty(Boolean(useDraft && draft.savedStatus === 'draft'));
      setSavedAt(draft?.updatedAt || ''); setError(''); setWithinQuery(''); setReady(true); loadedKey.current = key;
    }).catch(() => { setError('تعذّر فتح التخزين المحلي. تأكد من تفعيل تخزين بيانات المواقع في المتصفح.'); setReady(true); });
    return () => { cancelled = true; };
  }, [key, serverLog?.revision, queue.length, session?.user.id]);

  const commit = useCallback((next: Entry[], nextNote = note) => {
    if (!session || readOnly) return;
    setEntries(next); setNote(nextNote); setDirty(true); setError('');
    const updatedAt = new Date().toISOString(); setSavedAt(updatedAt);
    void saveDraft({ key, userId: session.user.id, siteId, date, entries: draftEntries(next), expectedRevision: revision, note: nextNote, updatedAt, savedStatus: 'draft', recordedAt, archived: false }).catch(() => setError('لم تُحفظ المسودة. مساحة الجهاز غير كافية أو التخزين المحلي غير متاح.'));
  }, [session, readOnly, note, key, siteId, date, revision, recordedAt]);
  const addWorker = useCallback((worker: Worker) => {
    if (readOnly) return;
    if (entries.some(entry => entry.workerId === worker.id)) { toast('هذا العامل موجود في الكشف بالفعل', 'info'); return; }
    commit([...entries, { workerId: worker.id, hours: 8, workerName: worker.name, workerCode: worker.code, tradeSnapshot: worker.trade }]); setQuery(''); setActiveResult(0); setSearchOpen(false); inputRef.current?.focus();
  }, [entries, commit, readOnly, toast]);
  useEffect(() => {
    if (!route.workerId || !ready || handledWorker.current === `${key}:${route.workerId}`) return;
    const worker = workersMap.get(route.workerId);
    handledWorker.current = `${key}:${route.workerId}`;
    if (worker && !readOnly && worker.active) addWorker(worker);
  }, [route.workerId, ready, key, readOnly, workersMap, addWorker]);

  const copyYesterday = async () => {
    if (!session || !data) return;
    const yesterday = shiftDate(date, -1);
    const draft = await getDraft(draftKey(session.user.id, siteId, yesterday));
    const previous = draft?.entries.length ? draft.entries : data.logs.find(log => log.siteId === siteId && log.date === yesterday)?.entries;
    if (!previous?.length) { toast('لا يوجد كشف ليوم أمس في هذا الموقع', 'info', 'يمكنك إضافة العمال مباشرة من مربع البحث.'); setConfirm(null); return; }
    const copied = previous.filter(entry => workersMap.get(entry.workerId)?.active).map(entry => ({ workerId: entry.workerId, hours: 8 }));
    commit(copied); setConfirm(null); toast(`تم نسخ ${copied.length} عاملاً من كشف الأمس`, 'success', 'تم ضبط ساعات الجميع على ٨ ساعات. عدّل الاستثناءات فقط.');
  };
  const submit = async () => {
    if (!session || !data || !ready || readOnly || submitting) return;
    if (!siteId) { setError('يرجى اختيار موقع العمل.'); return; }
    if (!entries.length) { setError('أضف عاملاً واحداً على الأقل قبل حفظ الكشف.'); inputRef.current?.focus(); return; }
    if (entries.some(entry => entry.dailyWageOverride !== null && entry.dailyWageOverride !== undefined && (!Number.isInteger(entry.dailyWageOverride) || entry.dailyWageOverride < 1 || entry.dailyWageOverride > 100000000))) { setError('تحقق من أجر اليوم؛ يجب أن يكون رقماً صحيحاً أكبر من صفر.'); return; }
    if (entries.some(entry => entry.tradeOverride && entry.tradeOverride.trim().length < 2)) { setError('صفة اليوم يجب أن تتكوّن من حرفين على الأقل.'); return; }
    if (entries.some(entry => !Number.isFinite(entry.hours) || entry.hours < 0.25 || entry.hours > 24 || (entry.hours * 4) % 1 !== 0)) { setError('يجب أن تكون ساعات كل عامل بين ربع ساعة و٢٤ ساعة، بمضاعفات ربع ساعة.'); return; }
    setSubmitting(true); setError('');
    try {
      const transactionId = crypto.randomUUID(); const createdAt = new Date().toISOString();
      const payload = { transactionId, expectedUserId: session.user.id, siteId, date, expectedRevision: revision, entries: payloadEntries(entries), note, recordedAt, expectedInstanceId: session.instanceId };
      await queueSubmission({ id: transactionId, userId: session.user.id, payload, createdAt, attempts: 0, status: 'queued' }, { key, userId: session.user.id, siteId, date, entries: draftEntries(entries), expectedRevision: revision, note, updatedAt: createdAt, queuedId: transactionId, savedStatus: 'queued', recordedAt });
      setDirty(false); await refreshQueue();
      void navigator.storage?.persist?.(); void registerBackgroundSync();
      toast(online ? 'تم حفظ الكشف، وجارٍ إرساله للإدارة' : 'تم حفظ الكشف على هذا الجهاز', 'success', online ? 'لا حاجة إلى إعادة الإرسال؛ لكل كشف معرّف يمنع التكرار.' : 'سيُرسل عند عودة الإنترنت، وسيظل محفوظاً عند إغلاق التطبيق.');
      if (online) void syncNow();
    } catch (error) { setError(errorMessage(error)); }
    finally { setSubmitting(false); }
  };
  const resolve = async () => {
    if (!queued || !online || submitting) return;
    setSubmitting(true);
    try {
      const latest = await api<DailyLog[]>(`/logs?from=${date}&to=${date}`, { signal: AbortSignal.timeout(10_000) });
      await removeQueued(queued.id, { deleteDraftKey: key });
      setRemoteLog(latest.find(log => log.siteId === siteId)); setDirty(false); dirtyRef.current = false; loadedKey.current = ''; setConfirm(null);
      await refresh(); await refreshQueue(); toast('تم فتح النسخة الأحدث', 'success', 'راجع الكشف وأعد إدخال تعديلاتك قبل الإرسال.');
    } catch (error) { toast(errorMessage(error), 'error', 'النسخة المحلية لم تُحذف.'); }
    finally { setSubmitting(false); }
  };
  if (!data || !session) return null;
  return <div className="attendance-page page-enter">
    <PageHeader eyebrow={isAdmin ? 'إدارة الحضور الميداني' : `مرحباً، ${session.user.name.split(' ')[0]}`} title="تسجيل الحضور" description="سجّل فريقك بدقّة، ونحن نتولّى بقية التفاصيل." actions={<Button variant="secondary" icon={<Copy size={17} />} disabled={readOnly || !siteId || !ready} onClick={() => entries.length ? setConfirm('copy') : void copyYesterday()}>نسخ كشف الأمس</Button>} />
    <section className="card attendance-smart-header"><div className="smart-header-fields"><Field label="موقع العمل" required><div className="input-with-icon"><Building2 size={18} /><select className="input" value={siteId} disabled={!isAdmin && data.sites.length === 1} onChange={event => { setSiteId(event.target.value); setDirty(false); dirtyRef.current = false; navigate('attendance', { siteId: event.target.value, date }); }} aria-label="موقع العمل">{data.sites.filter(site => site.active || site.id === siteId).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}{!data.sites.length && <option value="">لم يُعيّن لك موقع بعد</option>}</select>{!isAdmin && data.sites.length === 1 && <LockKeyhole size={14} className="locked-icon" />}</div></Field><Field label="تاريخ الحضور" required><div className="input-with-icon"><CalendarDays size={18} /><input className="input date-input" type="date" value={date} max={data.today} min={shiftDate(data.today, -365)} onChange={event => { if (!event.target.value) return; setDate(event.target.value); setDirty(false); dirtyRef.current = false; navigate('attendance', { siteId, date: event.target.value }); }} aria-label="تاريخ الحضور" /></div></Field></div><div className="smart-header-summary"><div><span className="summary-icon"><UsersRound size={20} /></span><span><small>عدد العمال</small><strong><b className="num">{number(entries.length)}</b> عامل</strong></span></div><span className="summary-divider" /><div><span className="summary-icon"><Clock3 size={20} /></span><span><small>إجمالي الساعات</small><strong><b className="num">{number(totalHours, totalHours % 1 ? 2 : 0)}</b> ساعة</strong></span></div></div></section>
    {queued && <div className={`notice ${queued.status === 'conflict' ? 'notice-red' : 'notice-amber'} attendance-status-notice`}>{queued.status === 'conflict' ? <AlertTriangle size={20} /> : <CloudOff size={20} />}<div><strong>{queued.status === 'conflict' ? 'الكشف محفوظ ويحتاج إلى مراجعة' : 'الكشف محفوظ في قائمة المزامنة'}</strong><p>{queued.error || 'سيُرسل تلقائياً عند عودة الاتصال. التعديل متاح بعد اكتمال المزامنة.'}</p></div>{queued.status === 'conflict' ? <Button variant="secondary" disabled={!online} onClick={() => setConfirm('resolve')}>معالجة التعارض</Button> : <Button variant="secondary" loading={syncing} onClick={() => void syncNow(true)}>مزامنة الآن</Button>}</div>}
    {archived && <div className="notice notice-blue attendance-status-notice"><LockKeyhole size={20} /><div><strong>هذا الكشف محفوظ في الأرشيف ومحمي من التعديل</strong><p>الحضور المؤرشف يبقى متاحاً للتدقيق، ولا يمكن إعادة إرساله ككشف جديد.</p></div>{isAdmin && <Button variant="secondary" onClick={() => navigate('archives')}>فتح الأرشيف</Button>}</div>}
    {paymentLocked && !archived && <div className="notice notice-blue attendance-status-notice"><LockKeyhole size={20} /><div><strong>هذا الكشف مرتبط بصرف رواتب مسجل</strong><p>محمي من التعديل والإرجاع حتى إلغاء قيود الصرف المرتبطة به مع توثيق السبب أولاً.</p></div><Button variant="secondary" onClick={() => navigate('payments', { siteId, date })}>فتح سجل الصرف</Button></div>}
    {!queued && approved && !archived && !paymentLocked && <div className="notice notice-green attendance-status-notice"><ShieldCheck size={21} /><div><strong>{editApproved ? 'أنت تعدّل كشفاً معتمداً' : 'تم اعتماد هذا الكشف من الإدارة'}</strong><p>{editApproved ? 'سيُعاد الكشف إلى قائمة المراجعة بعد حفظ التعديلات.' : 'الساعات مدرجة في تقارير الأجور. التعديل متاح لمدير الرواتب فقط.'}</p></div>{isAdmin && !editApproved && <Button variant="secondary" onClick={() => setEditApproved(true)} icon={<ClipboardPenLine size={15} />}>تعديل الكشف</Button>}</div>}
    <div className="attendance-body-grid"><section className="card team-card"><CardHeading title="فريق العمل" subtitle="أضف العمال، ثم عدّل ساعات الحضور عند الحاجة" action={<Badge variant="neutral" dot={false}><b className="num">{entries.length}</b> عامل في الكشف</Badge>} />
      <div className="worker-search-section"><div className={`worker-search-box ${readOnly ? 'is-disabled' : ''}`}><Search size={20} /><input ref={inputRef} value={query} onChange={event => { setQuery(event.target.value); setActiveResult(0); setSearchOpen(true); }} onFocus={() => setSearchOpen(true)} onBlur={() => setTimeout(() => setSearchOpen(false), 150)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setActiveResult(value => Math.min(value + 1, results.length - 1)); setSearchOpen(true); } if (event.key === 'ArrowUp') { event.preventDefault(); setActiveResult(value => Math.max(0, value - 1)); } if (event.key === 'Enter' && searchOpen && results[activeResult]) { event.preventDefault(); addWorker(results[activeResult]); } if (event.key === 'Escape') setSearchOpen(false); }} placeholder="ابحث باسم العامل أو رقمه لإضافته..." disabled={readOnly || !ready || !siteId} aria-label="البحث عن عامل لإضافته" role="combobox" aria-expanded={searchOpen && !readOnly} aria-controls="worker-results" aria-autocomplete="list" aria-activedescendant={searchOpen && results[activeResult] ? `result-${results[activeResult].id}` : undefined} /><kbd>Enter ↵</kbd>{searchOpen && !readOnly && <div className="worker-search-results" id="worker-results" role="listbox"><div className="search-results-caption"><span>{query ? 'نتائج البحث' : 'إضافة سريعة من دليل العمال'}</span><small>٨ ساعات افتراضياً</small></div>{results.map((worker, index) => <button key={worker.id} id={`result-${worker.id}`} role="option" aria-selected={index === activeResult} className={index === activeResult ? 'focused' : ''} onMouseDown={event => event.preventDefault()} onClick={() => addWorker(worker)}><Avatar name={worker.name} small /><span><strong>{worker.name}</strong><small>{worker.trade} · <bdi>{worker.code}</bdi></small></span><span className="add-worker-symbol"><Plus size={18} /></span></button>)}{!results.length && <div className="search-no-workers"><Search size={22} /><p>{query ? 'لا توجد نتائج، أو أن العامل مضاف مسبقاً.' : 'أُضيف جميع العمال النشطين إلى الكشف.'}</p></div>}</div>}</div><span className="worker-search-hint"><Info size={12} />ابحث ضمن {number(data.workers.filter(worker => worker.active).length)} عامل نشط. لا يمكن تكرار العامل في الكشف نفسه.</span></div>
      {error && <div className="attendance-error"><InlineError message={error} /></div>}
      {!ready || scopeLoading ? <div className="loading-section"><LoaderCircle className="spin" size={26} /><p>جارٍ فتح الكشف المحفوظ...</p></div> : entries.length ? <><div className="team-list-toolbar"><span><span className="small-live"><i /></span>قائمة الحضور</span><div>{entries.length > 8 && <div className="team-filter"><Search size={14} /><input value={withinQuery} onChange={event => setWithinQuery(event.target.value)} placeholder="بحث داخل الكشف" aria-label="بحث داخل الكشف" /></div>}<button disabled={readOnly} onClick={() => setConfirm('reset')}><RotateCcw size={13} />ضبط الجميع على ٨ ساعات</button></div></div><div className="team-column-head"><span>اسم العامل والصفة</span><span>ساعات العمل</span><span /></div><div className="worker-attendance-list">{visibleEntries.map((entry, index) => {
        const worker = workersMap.get(entry.workerId); if (!worker) return null;
        const invalid = entry.hours < 0.25 || entry.hours > 24 || (entry.hours * 4) % 1 !== 0;
        return <div className={`worker-attendance-card ${invalid ? 'invalid-hours' : ''}`} key={entry.workerId}><div className="worker-card-identity"><span className="worker-row-index num">{String(index + 1).padStart(2, '0')}</span><Avatar name={worker.name} color={['green', 'blue', 'violet', 'amber'][index % 4]} /><span><strong>{worker.name}</strong><small><span>{entry.tradeOverride || entry.tradeSnapshot || worker.trade}</span><i /><bdi className="num">{worker.code}</bdi></small></span></div><div className="hours-controls" dir="ltr"><button type="button" aria-label={`إنقاص ساعة للعامل ${worker.name}`} disabled={readOnly || entry.hours <= 0.25} onClick={() => commit(entries.map(item => item.workerId === entry.workerId ? { ...item, hours: Math.max(0.25, item.hours - 1) } : item))}><Minus size={17} /></button><label><input type="number" min="0.25" max="24" step="0.25" inputMode="decimal" value={entry.hours || ''} disabled={readOnly} aria-label={`ساعات ${worker.name}`} onChange={event => commit(entries.map(item => item.workerId === entry.workerId ? { ...item, hours: Number(event.target.value) } : item))} /><span>ساعة</span></label><button type="button" aria-label={`إضافة ساعة للعامل ${worker.name}`} disabled={readOnly || entry.hours >= 24} onClick={() => commit(entries.map(item => item.workerId === entry.workerId ? { ...item, hours: Math.min(24, item.hours + 1) } : item))}><Plus size={17} /></button></div><div className="worker-card-end">{entry.hours > 8 && <span className="overtime-label">إضافي</span>}<IconButton label={`إزالة ${worker.name} من الكشف`} disabled={readOnly} onClick={() => commit(entries.filter(item => item.workerId !== entry.workerId))}><Trash2 size={16} /></IconButton></div><div className="daily-entry-controls"><button type="button" className="daily-entry-toggle" onClick={() => setExpandedEntries(current => { const next = new Set(current); if (next.has(entry.workerId)) next.delete(entry.workerId); else next.add(entry.workerId); return next; })}><ClipboardPenLine size={13} />صفة وأجر هذا اليوم فقط{(entry.tradeOverride || entry.dailyWageOverride) && <Badge variant="warning" dot={false}>استثناء يومي</Badge>}<ChevronDown size={13} /></button>{(expandedEntries.has(entry.workerId) || entry.tradeOverride || entry.dailyWageOverride) && <div className="daily-entry-fields"><Field label={`صفة اليوم للعامل ${worker.name}`} hint="لا تغيّر صفة العامل الأساسية"><input className="input" list="daily-trade-options" value={entry.tradeOverride || ''} disabled={!canEditDay} maxLength={80} placeholder={entry.tradeSnapshot || worker.trade} onChange={event => commit(entries.map(item => item.workerId === entry.workerId ? { ...item, tradeOverride: event.target.value || null } : item))} /></Field><Field label={`أجر اليوم للعامل ${worker.name}`} hint="اختياري؛ يُعتمد لهذا اليوم فقط"><div className="input-affix"><input className="input num" type="number" inputMode="numeric" min="1" max="100000000" step="1" value={entry.dailyWageOverride ?? ''} disabled={!canEditDay} placeholder="حسب اعتماد الإدارة" onChange={event => commit(entries.map(item => item.workerId === entry.workerId ? { ...item, dailyWageOverride: event.target.value ? Number(event.target.value) : null } : item))} /><span>د.ع / يوم</span></div></Field><p><Info size={12} />{canEditDay ? 'هذا استثناء للكشف الحالي، ويُعاد الأجر والصفة الأساسيان تلقائياً في اليوم التالي. لا تظهر الأجور الأساسية للمشرف.' : archived || approved ? 'الكشف محفوظ أو معتمد؛ لا يمكن تعديل الاستثناء هنا.' : 'تعديل الصفة والأجر متاح للمشرف ليوم الحضور الحالي فقط وبحسب صلاحية المدير.'}</p></div>}</div></div>;
      })}</div>{!visibleEntries.length && <EmptyState title="لا توجد نتائج داخل الكشف" description="جرّب الاسم أو رقم العامل." />}<div className="team-list-footer"><ShieldCheck size={14} />{readOnly ? 'الكشف محفوظ. لا توجد تغييرات غير مرسلة.' : 'تُحفظ تعديلاتك تلقائياً على هذا الجهاز.'}{dirty && <Badge variant="success" dot={false}><CheckCircle2 size={11} />مسودة محفوظة</Badge>}</div></> : <EmptyState icon={<UsersRound size={31} />} title="فريقك يبدأ من هنا" description="ابحث عن عامل لإضافته، أو انسخ فريق أمس بلمسة واحدة." action={<Button variant="secondary" disabled={readOnly} onClick={() => void copyYesterday()} icon={<Copy size={16} />}>نسخ كشف الأمس</Button>} />}
    </section><aside className="attendance-summary-aside"><section className="card attendance-summary-card"><CardHeading title="ملخص الكشف" icon={<ClipboardPenLine size={18} />} /><div className="summary-site"><span><Building2 size={22} /></span><div><strong>{site?.name || 'اختر موقع العمل'}</strong><small>{date ? fullDate(date) : 'اختر التاريخ'}</small></div></div><div className="summary-data"><div><span>العمال المسجّلون</span><strong><b className="num">{entries.length}</b> عامل</strong></div><div><span>إجمالي ساعات العمل</span><strong><b className="num">{number(totalHours, totalHours % 1 ? 2 : 0)}</b> ساعة</strong></div><div><span>متوسط ساعات العامل</span><strong><b className="num">{entries.length ? number(totalHours / entries.length, 1) : '0'}</b> ساعة</strong></div><div><span>حالة الكشف</span><Badge variant={queued ? 'warning' : dirty ? 'neutral' : approved ? 'success' : 'blue'}>{queued ? 'محفوظ محلياً' : dirty || !hasSavedLog ? 'مسودة' : statusLabels[(serverLog?.status || loadedStatus) as LogStatus] || 'مسودة'}</Badge></div></div><div className="summary-note"><Field label="ملاحظات المشرف" hint="اختياري — تظهر للإدارة عند مراجعة الكشف"><textarea className="input" rows={3} maxLength={1000} disabled={readOnly} value={note} onChange={event => commit(entries, event.target.value)} placeholder="أي ملاحظات عن حضور الفريق..." /></Field></div><div className="summary-submit"><Button className="full-width" disabled={readOnly || !ready || !siteId || !entries.length || (!dirty && hasSavedLog)} loading={submitting} icon={online ? <Send size={17} /> : <Save size={17} />} onClick={() => void submit()}>{queued ? 'الكشف بانتظار المزامنة' : approved && !editApproved ? 'الكشف معتمد' : online ? 'حفظ وإرسال الكشف' : 'حفظ الكشف محلياً'}</Button><p><ShieldCheck size={12} />{online ? 'إرسال آمن دون تكرار السجلات' : 'سيتم الإرسال تلقائياً عند عودة الاتصال'}</p></div></section><div className="attendance-guidance"><span><Info size={17} /></span><div><strong>ساعات دقيقة، حقوق محفوظة</strong><p>اليوم الكامل = ٨ ساعات. يمكنك تسجيل نصف يوم أو ساعات إضافية. تُراجع الإدارة أي تداخل بين المواقع.</p></div></div>{!isAdmin && <div className="supervisor-privacy"><LockKeyhole size={15} /><p>الأجور الأساسية والتقارير المالية للإدارة فقط. يمكنك تحديد صفة وأجر استثنائيين لهذا اليوم بحسب صلاحيات حسابك، دون تغيير الدليل الأساسي.</p></div>}</aside></div>
    <datalist id="daily-trade-options">{[...new Set(data.workers.map(worker => worker.trade))].map(trade => <option key={trade} value={trade} />)}</datalist>
    <div className="attendance-mobile-action"><div><strong><b className="num">{entries.length}</b> عامل <i /> <b className="num">{number(totalHours, totalHours % 1 ? 1 : 0)}</b> ساعة</strong><small>{queued ? 'محفوظ على الجهاز' : dirty ? 'تم حفظ المسودة تلقائياً' : hasSavedLog ? statusLabels[(serverLog?.status || loadedStatus) as LogStatus] || 'مسودة محفوظة' : 'كشف جديد'}</small></div><Button loading={submitting} disabled={readOnly || !ready || !siteId || !entries.length || (!dirty && hasSavedLog)} icon={<Send size={16} />} onClick={() => void submit()}>{queued ? 'تم الحفظ' : 'حفظ الكشف'}</Button></div>
    {confirm && <Modal title={confirm === 'copy' ? 'نسخ فريق يوم أمس؟' : confirm === 'reset' ? 'ضبط ساعات الفريق؟' : 'استبدال النسخة المحلية؟'} onClose={() => setConfirm(null)} footer={<><Button variant="secondary" onClick={() => setConfirm(null)}>إلغاء</Button><Button variant={confirm === 'resolve' ? 'danger' : 'primary'} loading={confirm === 'resolve' && submitting} onClick={() => { if (confirm === 'copy') void copyYesterday(); else if (confirm === 'reset') { commit(entries.map(entry => ({ ...entry, hours: 8 }))); setConfirm(null); toast('تم ضبط ساعات الفريق على ٨ ساعات'); } else void resolve(); }}>{confirm === 'copy' ? 'نسخ فريق الأمس' : confirm === 'reset' ? 'نعم، ضبط الجميع' : 'استبدال بالنسخة الأحدث'}</Button></>}><div className={`confirm-illustration ${confirm === 'resolve' ? 'warning' : ''}`}>{confirm === 'copy' ? <Copy size={32} /> : confirm === 'reset' ? <Clock3 size={32} /> : <AlertTriangle size={32} />}</div><p className="confirm-description">{confirm === 'copy' ? 'سيتم استبدال القائمة الحالية بعمال يوم أمس في الموقع نفسه، مع تعيين ٨ ساعات لكل عامل. ستبقى النسخة السابقة في الخادم دون تغيير حتى ترسل الكشف.' : confirm === 'reset' ? `سيتم تعيين ٨ ساعات لجميع العمال (${entries.length}) في هذا الكشف. تأكد من تعديل حالات الدوام الجزئي والإضافي قبل الإرسال.` : 'سيتم حذف هذا الإرسال المحلي وفتح الكشف الموجود في الخادم. دوّن تعديلاتك أولاً، ثم أعد تطبيقها على النسخة الأحدث. لن يُحذف أي سجل من الخادم.'}</p></Modal>}
  </div>;
}
