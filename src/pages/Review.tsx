import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, CalendarDays, Check, CheckCheck, ClipboardCheck, Clock3, Eye, RefreshCw, Search, ShieldCheck, UsersRound, XCircle, Save, ArrowLeft, Info } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, errorMessage } from '../lib/api';
import { dateLabel, money, number, statusLabels } from '../lib/format';
import { Avatar, Badge, Button, CardHeading, Checkmark, EmptyState, Field, InlineError, Modal, PageHeader, Pagination } from '../components/UI';
import type { Anomaly, DailyLog, Entry } from '../types';

type Tab = 'pending' | 'all' | 'approved' | 'anomalies';
export default function Review() {
  const { data, route, refresh, online, toast, navigate } = useApp();
  const [tab, setTab] = useState<Tab>(route.siteId ? 'all' : 'pending');
  const [siteId, setSiteId] = useState(route.siteId || '');
  const [date, setDate] = useState(route.date || '');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(new Set<string>());
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [editEntries, setEditEntries] = useState<Entry[]>([]);
  const [editNote, setEditNote] = useState('');
  const [edited, setEdited] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [scope, setScope] = useState<{ date: string; logs: DailyLog[]; anomalies: Anomaly[] }>();
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeVersion, setScopeVersion] = useState(0);
  useEffect(() => {
    if (!date || !online) { setScopeLoading(false); return; }
    let cancelled = false; setScopeLoading(true);
    void Promise.all([api<DailyLog[]>(`/logs?from=${date}&to=${date}`), api<Anomaly[]>(`/anomalies?from=${date}&to=${date}`)]).then(([logs, anomalies]) => {
      if (!cancelled) setScope({ date, logs, anomalies });
    }).catch(error => { if (!cancelled) toast(errorMessage(error), 'error'); }).finally(() => { if (!cancelled) setScopeLoading(false); });
    return () => { cancelled = true; };
  }, [date, online, scopeVersion]);
  const logPool = date && scope?.date === date ? scope.logs : data?.logs || [];
  const anomalyPool = date && scope?.date === date ? scope.anomalies : data?.anomalies || [];
  useEffect(() => { if (route.siteId) { setSiteId(route.siteId); setTab('all'); } if (route.date) setDate(route.date); }, [route.siteId, route.date]);
  useEffect(() => { setPage(1); setSelected(new Set()); }, [tab, siteId, date, query]);
  const filtered = useMemo(() => logPool.filter(log => (tab === 'all' || tab === 'anomalies' || log.status === tab) && (!siteId || log.siteId === siteId) && (!date || log.date === date) && (!query || log.siteName.includes(query) || log.submittedByName.includes(query))), [logPool, tab, siteId, date, query]);
  if (!data) return null;
  const anomalies = anomalyPool.filter(item => (!date || item.date === date) && (!siteId || item.logIds.some(id => logPool.find(log => log.id === id)?.siteId === siteId)));
  const anomalyLogIds = new Set(anomalyPool.flatMap(item => item.logIds));
  const workerMap = new Map(data.workers.map(worker => [worker.id, worker]));
  const pendingCount = logPool.filter(log => log.status === 'pending').length;
  const approvedCount = logPool.filter(log => log.status === 'approved').length;
  const paginated = filtered.slice((page - 1) * 12, page * 12);
  const visiblePending = paginated.filter(log => log.status === 'pending');
  const selectedLog = logPool.find(log => log.id === selectedLogId);
  const detailAnomalies = anomalyPool.filter(item => selectedLog && item.logIds.includes(selectedLog.id));
  const detailCost = editEntries.reduce((sum, entry) => sum + entry.hours * (entry.wageSnapshot ?? workerMap.get(entry.workerId)?.dailyWage ?? 0) / 8, 0);
  const openLog = (log: DailyLog) => { if (log.archived) { navigate('archives'); return; } setSelectedLogId(log.id); setEditEntries(log.entries.map(entry => ({ ...entry }))); setEditNote(log.note); setEdited(false); setRejecting(false); setReason(''); setError(''); };
  const closeLog = () => { if (!busy) { setSelectedLogId(null); setError(''); } };
  const approve = async () => {
    if (!selectedLog || edited) return;
    setBusy(true); setError('');
    try { await api(`/logs/${selectedLog.id}/approve`, { method: 'POST', body: JSON.stringify({ expectedRevision: selectedLog.revision }) }); await refresh(); setScopeVersion(value => value + 1); setSelectedLogId(null); toast('تم اعتماد الكشف بنجاح', 'success', 'أصبحت الساعات والمستحقات متاحة في التقارير الأسبوعية.'); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!selectedLog || selectedLog.paymentLocked) return;
    if (editEntries.some(entry => !entry.hours || entry.hours > 24 || entry.hours < 0.25 || (entry.hours * 4) % 1 !== 0)) { setError('تحقق من الساعات؛ الحد المسموح من ربع ساعة إلى ٢٤ ساعة بمضاعفات ربع ساعة.'); return; }
    setBusy(true); setError('');
    try { await api(`/logs/${selectedLog.id}`, { method: 'PATCH', body: JSON.stringify({ expectedRevision: selectedLog.revision, entries: editEntries.map(({ workerId, hours }) => ({ workerId, hours })), note: editNote }) }); await refresh(); setScopeVersion(value => value + 1); setSelectedLogId(null); toast('تم حفظ التعديلات', 'success', 'الكشف بانتظار المراجعة والاعتماد مجدداً.'); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const reject = async () => {
    if (!selectedLog || reason.trim().length < 3) { setError('يرجى توضيح سبب إعادة الكشف للمشرف.'); return; }
    setBusy(true); setError('');
    try { await api(`/logs/${selectedLog.id}/reject`, { method: 'POST', body: JSON.stringify({ expectedRevision: selectedLog.revision, reason }) }); await refresh(); setScopeVersion(value => value + 1); setSelectedLogId(null); toast('تم إرجاع الكشف للتعديل', 'info', 'سيظهر السبب للمشرف عند فتح الكشف.'); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const bulkApprove = async () => {
    setBusy(true); let count = 0; let failed = '';
    for (const id of selected) {
      const log = logPool.find(log => log.id === id); if (!log || log.status !== 'pending') continue;
      try { await api(`/logs/${id}/approve`, { method: 'POST', body: JSON.stringify({ expectedRevision: log.revision }) }); count++; }
      catch (error) { failed = errorMessage(error); break; }
    }
    await refresh(); setScopeVersion(value => value + 1); setSelected(new Set()); setBulkOpen(false); setBusy(false);
    if (count) toast(`تم اعتماد ${count} كشف بنجاح`);
    if (failed) toast('لم تُعتمد بقية الكشوف', 'error', failed);
  };
  const toggle = (id: string) => setSelected(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return <div className="review-page page-enter"><PageHeader eyebrow="التحقّق قبل الاعتماد" title="مراجعة السجلات" description="راجع كشوف المواقع، عالج التعارضات، واعتمد ساعات العمل بثقة." actions={<Button variant="secondary" loading={refreshing} icon={<RefreshCw size={16} />} onClick={async () => { setRefreshing(true); await refresh(); setScopeVersion(value => value + 1); setRefreshing(false); toast('تم تحديث قائمة السجلات'); }}>تحديث البيانات</Button>} />
    <div className="review-summary-grid"><div><span className="stat-icon icon-amber"><Clock3 size={20} /></span><span><strong className="num">{pendingCount}</strong><small>كشوف بانتظار الاعتماد</small></span><Badge variant="warning" dot={false}>تحتاج مراجعتك</Badge></div><div><span className="stat-icon icon-green"><ShieldCheck size={20} /></span><span><strong className="num">{number(approvedCount)}</strong><small>كشوف معتمدة</small></span></div><div><span className="stat-icon icon-red"><AlertTriangle size={20} /></span><span><strong className="num">{anomalyPool.length}</strong><small>تنبيهات تداخل بين المواقع</small></span><button className="text-link" onClick={() => setTab('anomalies')}>عرض<ArrowLeft size={14} /></button></div></div>
    <section className="card review-table-card"><div className="page-tabs review-tabs" role="tablist">{([{ id: 'pending', label: 'بانتظار الاعتماد', count: pendingCount }, { id: 'all', label: 'كافة السجلات', count: logPool.length }, { id: 'approved', label: 'المعتمدة', count: approvedCount }, { id: 'anomalies', label: 'تنبيهات التعارض', count: anomalyPool.length }] as const).map(item => <button key={item.id} role="tab" aria-selected={tab === item.id} className={`${tab === item.id ? 'active' : ''} ${item.id === 'anomalies' ? 'anomaly-tab' : ''}`} onClick={() => setTab(item.id)}>{item.id === 'anomalies' && <AlertTriangle size={15} />}{item.label}<b className="num">{item.count}</b></button>)}</div>
    <div className="table-filters"><div className="table-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="ابحث عن موقع أو مشرف..." aria-label="البحث في السجلات" /></div><select className="input" value={siteId} onChange={event => setSiteId(event.target.value)} aria-label="تصفية السجلات حسب الموقع"><option value="">جميع المواقع</option>{data.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select><input type="date" className="input date-input" value={date} max={data.today} onChange={event => setDate(event.target.value)} aria-label="تصفية السجلات حسب التاريخ" />{(siteId || date || query) && <button className="text-link" onClick={() => { setSiteId(''); setDate(''); setQuery(''); }}>مسح التصفية</button>}{scopeLoading && <Badge variant="blue" dot={false}>جارٍ تحديث السجلات...</Badge>}{selected.size > 0 && <Button className="bulk-approve-btn" disabled={!online} icon={<CheckCheck size={16} />} onClick={() => setBulkOpen(true)}>اعتماد المحدد ({selected.size})</Button>}</div>
    {tab === 'anomalies' ? <><div className="anomaly-explanation"><Info size={18} /><p>تنبيه عند تجاوز <b className="num">12</b> ساعة عبر أكثر من موقع، وتنبيه حرج بعد <b className="num">16</b> ساعة. راجع ساعات كل موقع قبل اعتماد الكشف.</p></div>{anomalies.length ? <div className="table-scroll"><table className="data-table anomaly-table"><thead><tr><th>العامل</th><th>التاريخ</th><th>المواقع المسجّلة</th><th>إجمالي الساعات</th><th>مستوى التنبيه</th><th>الإجراء</th></tr></thead><tbody>{anomalies.map(item => <tr key={`${item.workerId}-${item.date}`}><td><div className="worker-table-name"><Avatar name={item.name} small /><span><strong>{item.name}</strong><small className="num">{item.code}</small></span></div></td><td>{dateLabel(item.date, true)}</td><td><div className="anomaly-sites">{item.sites.map(site => <span key={site}>{site}</span>)}</div></td><td><strong className={`num ${item.severity === 'critical' ? 'danger-text' : 'amber-text'}`}>{item.totalHours}</strong> ساعة</td><td><Badge variant={item.severity === 'critical' ? 'danger' : 'warning'}>{item.severity === 'critical' ? 'تعارض حرج' : 'ساعات مرتفعة'}</Badge></td><td><Button variant="secondary" className="btn-small" icon={<Eye size={14} />} onClick={() => { const log = logPool.find(log => log.id === item.logIds[0]); if (log) openLog(log); }}>فتح الكشف</Button></td></tr>)}</tbody></table></div> : <EmptyState icon={<ShieldCheck size={30} />} title="لا توجد تعارضات في الفترة المحددة" description="ساعات فرقك موزّعة ضمن الحدود الطبيعية." />}</> : filtered.length ? <><div className="table-scroll"><table className="data-table review-data-table"><thead><tr><th className="checkbox-cell"><Checkmark checked={visiblePending.length > 0 && visiblePending.every(log => selected.has(log.id))} onChange={() => setSelected(previous => { const next = new Set(previous); const allSelected = visiblePending.every(log => next.has(log.id)); visiblePending.forEach(log => allSelected ? next.delete(log.id) : next.add(log.id)); return next; })} label="تحديد كشوف الصفحة المعلّقة" /></th><th>الموقع والتاريخ</th><th>المشرف</th><th>العمال</th><th>الساعات</th><th>إجمالي الأجور</th><th>الحالة</th><th>الإجراء</th></tr></thead><tbody>{paginated.map(log => <tr key={log.id} className={selected.has(log.id) ? 'selected-row' : ''}><td className="checkbox-cell">{log.status === 'pending' && <Checkmark checked={selected.has(log.id)} onChange={() => toggle(log.id)} label={`تحديد كشف ${log.siteName} بتاريخ ${log.date}`} />}</td><td><div className="review-site-name"><strong>{log.siteName}{anomalyLogIds.has(log.id) && <AlertTriangle size={13} className="amber-text" />}</strong><small><CalendarDays size={11} />{dateLabel(log.date)}</small></div></td><td><span className="supervisor-cell"><span className="tiny-avatar">{log.submittedByName.charAt(0)}</span>{log.submittedByName}</span></td><td><span className="num table-number">{log.workerCount}</span></td><td><span className="num">{number(log.totalHours, log.totalHours % 1 ? 2 : 0)}</span><span className="table-unit"> س</span></td><td><span className="num table-number">{money(log.totalWages || 0)}</span><span className="table-unit"> د.ع</span></td><td><Badge variant={log.status === 'approved' ? 'success' : log.status === 'pending' ? 'warning' : 'danger'}>{statusLabels[log.status]}</Badge></td><td><Button variant="secondary" className="btn-small" icon={<Eye size={14} />} onClick={() => openLog(log)}>مراجعة</Button></td></tr>)}</tbody></table></div><Pagination page={page} pageSize={12} total={filtered.length} onChange={setPage} /></> : <EmptyState icon={<ClipboardCheck size={30} />} title="لا توجد سجلات مطابقة" description={tab === 'pending' ? 'تمت مراجعة جميع الكشوف المطابقة، أو لا توجد كشوف جديدة بعد.' : 'جرّب تغيير الموقع أو التاريخ لعرض سجلات أخرى.'} />}</section>
    <div className="page-footnote"><ShieldCheck size={14} />تُسجّل جميع عمليات التعديل والاعتماد في سجل نشاط النظام.</div>
    {selectedLog && <Modal title="مراجعة كشف الحضور" description={`${selectedLog.siteName} · ${dateLabel(selectedLog.date)}`} wide onClose={closeLog} footer={rejecting ? <><Button variant="secondary" disabled={busy} onClick={() => setRejecting(false)}>العودة للكشف</Button><Button variant="danger" loading={busy} onClick={() => void reject()} icon={<XCircle size={16} />}>تأكيد إرجاع الكشف</Button></> : <><Button variant="ghost" disabled={busy || !online || selectedLog.paymentLocked} onClick={() => setRejecting(true)} icon={<XCircle size={16} />}>إرجاع للتعديل</Button><span className="footer-spacer" />{edited ? <Button loading={busy} disabled={!online} onClick={() => void save()} icon={<Save size={16} />}>حفظ التعديلات للمراجعة</Button> : <Button loading={busy} disabled={!online || selectedLog.status === 'approved'} onClick={() => void approve()} icon={<CheckCheck size={17} />}>{selectedLog.status === 'approved' ? 'الكشف معتمد' : 'اعتماد الكشف'}</Button>}</>}>
      <div className="review-detail-summary"><div><small>المشرف المسؤول</small><strong>{selectedLog.submittedByName}</strong></div><div><small>عدد العمال</small><strong className="num">{editEntries.length}</strong></div><div><small>إجمالي الساعات</small><strong className="num">{number(editEntries.reduce((sum, item) => sum + item.hours, 0), 2)}</strong></div><div><small>إجمالي المستحقات</small><strong><bdi className="num">{money(detailCost)}</bdi> د.ع</strong></div></div>
      {error && <InlineError message={error} />}
      {selectedLog.paymentLocked && <div className="notice notice-blue"><ShieldCheck size={18} /><p>هذا الكشف مرتبط بصرف رواتب مسجل؛ لا يمكن تعديل ساعاته أو إرجاعه قبل إلغاء قيود الصرف المرتبطة به مع توثيق السبب.</p><Button variant="secondary" onClick={() => navigate('payments', { siteId: selectedLog.siteId, date: selectedLog.date })}>سجل الصرف</Button></div>}
      {rejecting ? <div className="reject-reason"><div className="notice notice-amber"><Info size={18} /><p>لن تُحتسب ساعات هذا الكشف في الرواتب إلى أن يعاد إرساله واعتماده.</p></div><Field label="سبب إرجاع الكشف" required><textarea className="input" rows={4} value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} placeholder="وضّح التعديلات المطلوبة من المشرف..." autoFocus /></Field></div> : <>{detailAnomalies.length > 0 && <div className="notice notice-amber detail-anomaly-notice"><AlertTriangle size={19} /><div><strong>يوجد تداخل في ساعات {detailAnomalies.length} عامل</strong><p>{detailAnomalies.map(item => `${item.name}: ${item.totalHours} ساعة عبر ${item.sites.length} مواقع`).join(' · ')}</p></div></div>}
      <div className="table-scroll review-detail-table"><table className="data-table"><thead><tr><th>اسم العامل</th><th>الصفة</th><th>ساعات العمل</th><th>أجرة اليوم</th><th>المستحقات</th></tr></thead><tbody>{editEntries.map(entry => { const worker = workerMap.get(entry.workerId); const anomaly = detailAnomalies.find(item => item.workerId === entry.workerId); return <tr key={entry.workerId} className={anomaly ? 'anomaly-row' : ''}><td><span className="detail-worker-name">{worker?.name}{anomaly && <AlertTriangle size={13} />}</span></td><td>{worker?.trade}</td><td><input type="number" className="input hours-review-input num" disabled={selectedLog.paymentLocked} aria-label={`تعديل ساعات ${worker?.name}`} value={entry.hours || ''} min="0.25" max="24" step="0.25" onChange={event => { setEditEntries(values => values.map(item => item.workerId === entry.workerId ? { ...item, hours: Number(event.target.value) } : item)); setEdited(true); }} /></td><td className="num">{money(entry.wageSnapshot ?? worker?.dailyWage ?? 0)}</td><td className="num">{money(entry.hours * (entry.wageSnapshot ?? worker?.dailyWage ?? 0) / 8)}</td></tr>; })}</tbody></table></div><div className="review-detail-note"><Field label="ملاحظات الكشف"><textarea className="input" rows={2} value={editNote} disabled={selectedLog.paymentLocked} onChange={event => { setEditNote(event.target.value); setEdited(true); }} placeholder="لا توجد ملاحظات على الكشف" maxLength={1000} /></Field></div>{edited && <div className="notice notice-blue"><Info size={17} /><p>سيُحفظ الكشف بحالة «بانتظار المراجعة» لضمان مراجعة التعديلات قبل إدراجها في الأجور.</p></div>}</>}
    </Modal>}
    {bulkOpen && <Modal title="اعتماد الكشوف المحددة؟" description="تُدرج مستحقات هذه الكشوف في التقارير المالية مباشرة." onClose={() => !busy && setBulkOpen(false)} footer={<><Button variant="secondary" disabled={busy} onClick={() => setBulkOpen(false)}>إلغاء</Button><Button loading={busy} icon={<CheckCheck size={17} />} onClick={() => void bulkApprove()}>اعتماد {selected.size} كشوف</Button></>}><div className="confirm-illustration"><ShieldCheck size={36} /></div><p className="confirm-description">أنت على وشك اعتماد {selected.size} كشوف حضور. تأكد من مراجعة الساعات والملاحظات قبل المتابعة.</p>{[...selected].some(id => anomalyLogIds.has(id)) && <div className="notice notice-amber"><AlertTriangle size={20} /><p>بعض الكشوف المحددة تحتوي على تنبيهات تعارض. يُفضّل فتحها ومراجعة العمال المعنيين قبل اعتمادها.</p></div>}</Modal>}
  </div>;
}
