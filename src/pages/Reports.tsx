import { useEffect, useMemo, useState } from 'react';
import { Building2, UsersRound, CalendarDays, FileSpreadsheet, Printer, ArrowLeft, ChartNoAxesCombined, Clock3, Wallet, ShieldCheck, Info, Search, Calculator, LoaderCircle, AlertTriangle, RefreshCw, LockKeyhole, Banknote } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, errorMessage } from '../lib/api';
import { exportPayroll } from '../lib/excel';
import { fetchArchive } from '../lib/archive-device';
import { dateLabel, money, number, shiftDate } from '../lib/format';
import { Avatar, Badge, Brand, Button, EmptyState, Field, PageHeader } from '../components/UI';
import { WeeklyPayrollForm } from '../components/WeeklyPayrollForm';
import type { PayrollReport } from '../types';

export default function Reports() {
  const { data, session, route, navigate, online, toast } = useApp();
  const [tab, setTab] = useState<'site' | 'workers'>('site');
  const [siteId, setSiteId] = useState(route.siteId || data?.sites[0]?.id || '');
  const [start, setStart] = useState(data?.weekStart || '');
  const [end, setEnd] = useState(data ? shiftDate(data.weekStart, 6) : '');
  const [period, setPeriod] = useState('current');
  const [applied, setApplied] = useState({ siteId, start, end, nonce: 0 });
  const [report, setReport] = useState<PayrollReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const archiveMode = Boolean(route.archiveId);
  useEffect(() => {
    if (route.archiveId && session) {
      let cancelled = false; setLoading(true); setError(''); setQuery(''); setTab('site');
      void fetchArchive(route.archiveId, session).then(archive => { if (!cancelled) setReport(archive.report); }).catch(error => { if (!cancelled) { setReport(null); setError(errorMessage(error)); } }).finally(() => { if (!cancelled) setLoading(false); });
      return () => { cancelled = true; };
    }
    if (!applied.start || !applied.end || (tab === 'site' && !applied.siteId)) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true); setError(''); setQuery('');
    const params = new URLSearchParams({ siteId: applied.siteId, start: applied.start, end: applied.end });
    api<PayrollReport>(`/reports/${tab}?${params}`, { signal: AbortSignal.timeout(15_000) }).then(value => { if (!cancelled) setReport(value); }).catch(error => { if (!cancelled) { setReport(null); setError(errorMessage(error)); } }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [applied, tab, route.archiveId, session?.user.id]);
  useEffect(() => { if (route.siteId) { setSiteId(route.siteId); setApplied(value => ({ ...value, siteId: route.siteId! })); } }, [route.siteId]);
  const visible = useMemo(() => {
    if (!report) return null;
    const rows = report.rows.filter(row => !query || row.name.includes(query) || row.trade.includes(query));
    return { ...report, rows, workerCount: rows.length, totalHours: rows.reduce((sum, row) => sum + row.totalHours, 0), workingDays: rows.reduce((sum, row) => sum + row.workingDays, 0), totalWages: rows.reduce((sum, row) => sum + row.totalWages, 0) };
  }, [report, query]);
  if (!data || !session) return null;
  const generate = () => {
    if (!start || !end || start > end) { toast('يرجى تحديد فترة صحيحة للتقرير', 'error'); return; }
    setApplied({ siteId, start, end, nonce: applied.nonce + 1 });
  };
  const setQuickPeriod = (value: string) => {
    setPeriod(value);
    if (value === 'custom') return;
    const from = value === 'current' ? data.weekStart : shiftDate(data.weekStart, -7);
    setStart(from); setEnd(shiftDate(from, 6));
  };
  const exportFile = async () => {
    if (!visible) return;
    setExporting(true);
    try { await exportPayroll(visible, tab === 'workers'); toast('تم تجهيز ملف Excel بنجاح', 'success', tab === 'site' ? 'الفورمة مطابقة للمعاينة، مع ٢٥ سطراً في كل ورقة وخانات التوقيع.' : 'يتضمن الكشف والإجمالي وبيانات الفترة المحددة.'); }
    catch (error) { toast(errorMessage(error), 'error'); }
    finally { setExporting(false); }
  };
  const emptyReport = <EmptyState title={query ? 'لا توجد نتائج مطابقة' : 'لا توجد مستحقات معتمدة بعد'} description={query ? 'جرّب اسماً آخر أو امسح البحث لعرض الجميع.' : 'اعتمد كشوف الحضور لهذا الموقع والفترة، ثم أعد إنشاء التقرير.'} action={!query ? <Button variant="secondary" onClick={() => navigate('review', { siteId: report?.site?.id })}>الانتقال إلى مراجعة السجلات<ArrowLeft size={15} /></Button> : undefined} />;
  const searchBar = <div className="report-table-toolbar no-print"><span>{tab === 'site' ? 'العمال المدرجون في الفورمة' : 'تفاصيل مستحقات العمال'} <b className="count-pill num">{visible?.rows.length || 0}</b></span><div className="table-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="بحث بالاسم أو الصفة..." aria-label="البحث في كشف الأجور" /></div></div>;
  return <div className="reports-page page-enter">
    <div className="no-print"><PageHeader eyebrow="وضوح في الأرقام، ثقة في القرار" title="التقارير الأسبوعية" description="كشوف دقيقة لكل موقع، ومستحقات واضحة لكل عامل." actions={<>{tab === 'site' && report?.site && <Button className="payment-report-link" variant="secondary" icon={<Banknote size={16} />} onClick={() => navigate('payments', { siteId: report.site!.id, start: report.start, end: report.end })}>سجل الصرف للفترة</Button>}<Button variant="secondary" disabled={!visible || loading || !visible.rows.length} icon={<Printer size={17} />} onClick={() => window.print()}>طباعة الكشف</Button><Button disabled={!visible || loading || !visible.rows.length} icon={<FileSpreadsheet size={17} />} loading={exporting} onClick={() => void exportFile()}>تصدير Excel</Button></>} />
      {archiveMode && <div className="notice notice-blue"><LockKeyhole size={18} /><p>تقرير مؤرشف محفوظ ببياناته الأصلية؛ تغيير الشركة أو الموقع أو الأجور لا يغيّر هذه النسخة.</p><Button variant="secondary" onClick={() => navigate('archives')}>العودة للأرشيف</Button></div>}
      {!archiveMode && <><div className="page-tabs report-tabs" role="tablist"><button role="tab" aria-selected={tab === 'site'} className={tab === 'site' ? 'active' : ''} onClick={() => setTab('site')}><Building2 size={17} />تقرير الموقع الأسبوعي</button><button role="tab" aria-selected={tab === 'workers'} className={tab === 'workers' ? 'active' : ''} onClick={() => setTab('workers')}><UsersRound size={17} />ملخص العمال عبر المواقع</button></div>
      <section className="card report-filters"><div className={`report-filter-grid ${tab === 'workers' ? 'cross-site-filters' : ''}`}>{tab === 'site' && <Field label="موقع العمل"><div className="input-with-icon"><Building2 size={17} /><select className="input" value={siteId} onChange={event => setSiteId(event.target.value)} aria-label="موقع التقرير">{[...data.sites, ...(data.deletedSites || [])].map(site => <option key={site.id} value={site.id}>{site.name}{data.deletedSites?.some(deleted => deleted.id === site.id) ? ' (محذوف — بيانات سابقة)' : !site.active ? ' (متوقف)' : ''}</option>)}{!data.sites.length && <option value="">أضف موقعاً أولاً</option>}</select></div></Field>}<Field label="الفترة"><select className="input" value={period} onChange={event => setQuickPeriod(event.target.value)} aria-label="الفترة الزمنية للتقرير"><option value="current">الأسبوع الحالي</option><option value="previous">الأسبوع السابق</option><option value="custom">فترة مخصصة</option></select></Field><Field label="من تاريخ"><input type="date" className="input date-input" value={start} onChange={event => { setStart(event.target.value); setPeriod('custom'); }} aria-label="بداية فترة التقرير" /></Field><Field label="إلى تاريخ"><input type="date" className="input date-input" value={end} min={start} onChange={event => { setEnd(event.target.value); setPeriod('custom'); }} aria-label="نهاية فترة التقرير" /></Field><Button loading={loading} disabled={!siteId && tab === 'site'} icon={<ChartNoAxesCombined size={17} />} onClick={generate}>عرض التقرير</Button></div><div className="report-filter-note"><ShieldCheck size={13} /><span>تُحتسب الكشوف المعتمدة فقط.{tab === 'site' ? ' ساعات المواقع الأخرى لا تدخل في هذا الكشف.' : ' يجمع هذا التقرير ساعات العامل من جميع المواقع.'}</span></div></section></>}
    </div>
    {loading ? <div className="card report-loading"><LoaderCircle className="spin" size={31} /><h3>نرتّب الأرقام من أجلك...</h3><p>جارٍ تجميع ساعات العمل والأجور للفترة المحددة.</p></div> : error ? <div className="card"><EmptyState icon={<AlertTriangle size={29} />} title="تعذّر تحميل التقرير" description={!online ? 'التقارير المالية تتطلب اتصالاً بالخادم. يمكنك متابعة تسجيل الحضور دون اتصال.' : error} action={<Button variant="secondary" icon={<RefreshCw size={16} />} onClick={generate}>إعادة المحاولة</Button>} /></div> : report && visible ? <>
      <div className="report-summary-grid no-print"><div className="report-mini-stat"><span className="stat-icon icon-blue"><UsersRound size={20} /></span><div><small>العمال في التقرير</small><strong><b className="num">{number(report.workerCount)}</b><span>عامل</span></strong></div></div><div className="report-mini-stat"><span className="stat-icon icon-violet"><Clock3 size={20} /></span><div><small>إجمالي الساعات</small><strong><b className="num">{number(report.totalHours, report.totalHours % 1 ? 2 : 0)}</b><span>ساعة</span></strong></div></div><div className="report-mini-stat"><span className="stat-icon icon-amber"><CalendarDays size={20} /></span><div><small>أيام العمل المكافئة</small><strong><b className="num">{number(report.workingDays, 2)}</b><span>يوم</span></strong></div></div><div className="report-mini-stat report-mini-total"><span className="stat-icon"><Wallet size={20} /></span><div><small>إجمالي المستحقات</small><strong><b className="num">{money(report.totalWages)}</b><span>د.ع</span></strong></div></div></div>
      {report.pendingCount > 0 && <div className="notice notice-amber report-pending-notice no-print"><Info size={18} /><p>يوجد <strong className="num">{report.pendingCount}</strong> كشف بانتظار الاعتماد خلال هذه الفترة، ولم يُدرج في الحسابات.</p><button onClick={() => navigate('review', { siteId: tab === 'site' ? report.site?.id : undefined })}>مراجعة الكشوف<ArrowLeft size={14} /></button></div>}
      {tab === 'site' ? <section className="card payroll-report-card weekly-form-preview" id="payroll-print">
        <div className="payroll-document-heading no-print"><div className="payroll-document-icon"><Building2 size={24} strokeWidth={1.6} /></div><div><h2>معاينة فورمة الأجور الأسبوعية</h2><p>{report.site?.name}<span>·</span>{dateLabel(report.start)}<span>إلى</span>{dateLabel(report.end)}</p></div><div className="payroll-document-meta"><Badge variant="success"><ShieldCheck size={12} />السجلات المعتمدة</Badge><small>نفس النموذج · ٨ أعمدة · ٢٥ سطراً · A4 عمودي</small></div></div>
        <p className="weekly-form-template-note no-print"><Info size={14} /><span>خانات التوقيع متروكة للتعبئة اليدوية. للطباعة المطابقة اختر A4 ومقياس 100%، وأوقف رؤوس وتذييلات المتصفح.</span></p>
        {searchBar}
        {visible.rows.length ? <WeeklyPayrollForm report={visible} /> : emptyReport}
      </section> : <section className="card payroll-report-card" id="payroll-print">
        <div className="print-header"><Brand compact /><div><h1>{report.companyName}</h1><p>ملخص أجور العمال عبر جميع المواقع</p></div><span>كشف معتمد<br /><bdi>{report.start} — {report.end}</bdi></span></div>
        <div className="payroll-document-heading"><div className="payroll-document-icon"><UsersRound size={24} strokeWidth={1.6} /></div><div><h2>كشف العمال الموحّد</h2><p><CalendarDays size={13} />{dateLabel(report.start)}<span>إلى</span>{dateLabel(report.end)}</p></div><div className="payroll-document-meta"><Badge variant="success"><ShieldCheck size={12} />السجلات المعتمدة</Badge><small>جميع المواقع<span>·</span>العملة: دينار عراقي</small></div></div>
        {searchBar}
        {visible.rows.length ? <div className="table-scroll payroll-table-scroll"><table className="data-table payroll-table"><thead><tr><th>اسم العامل</th><th>صفة العامل</th><th>مواقع العمل</th><th>إجمالي الساعات</th><th>عدد أيام العمل</th><th>مجموع الأجور</th></tr></thead><tbody>{visible.rows.map((row, i) => <tr key={row.workerId}><td><div className="payroll-worker"><Avatar name={row.name} small color={['green', 'blue', 'violet'][i % 3]} /><strong>{row.name}</strong></div></td><td><span className="trade-tag">{row.trade}</span></td><td><div className="report-site-chips" title={row.sites.join('، ')}><span>{row.sites[0]}</span>{row.sites.length > 1 && <b className="num">+{row.sites.length - 1}</b>}</div></td><td className="num">{number(row.totalHours, row.totalHours % 1 ? 2 : 0)}</td><td><span className="days-value num">{number(row.workingDays, 2)}</span></td><td className="payroll-wages num">{money(row.totalWages)}</td></tr>)}</tbody><tfoot><tr><th colSpan={3}>{query ? 'إجمالي النتائج المعروضة' : 'الإجمالي العام لجميع المواقع'}<small>{visible.rows.length} عامل</small></th><td className="num">{number(visible.totalHours, visible.totalHours % 1 ? 2 : 0)}</td><td className="num">{number(visible.workingDays, 2)}</td><td><strong className="num">{money(visible.totalWages)}</strong><span>د.ع</span></td></tr></tfoot></table></div> : emptyReport}
        <div className="payroll-table-footer"><span><ShieldCheck size={14} />الأجور محسوبة حسب ساعات العمل الفعلية والأجرة المثبّتة عند التسجيل.</span><span>أُصدر في {dateLabel(report.generatedAt.slice(0, 10))}</span></div><div className="print-signatures"><div>إعداد مسؤول الرواتب<span>{session.user.name}</span></div><div>مراجعة واعتماد<span>التوقيع: ................................</span></div><div>ختم المنشأة<span>................................</span></div></div><div className="print-footer"><span>رَصد — إدارة الحضور والأجور</span><span>تقرير صادر من السجلات المعتمدة فقط · {report.companyName}</span></div>
      </section>}
      <div className="report-formulas no-print"><div><span><Calculator size={18} /></span><p><strong>عدد أيام العمل</strong>إجمالي ساعات العامل ÷ ٨ <small>{tab === 'site' ? 'تظهر الأيام حتى ثلاث منازل دون تقريب القيمة المحتسبة' : 'يُعرض بمنزلتين عشريتين'}</small></p></div><div><span><Wallet size={18} /></span><p><strong>مجموع الأجور</strong>ساعات العمل × (أجرة اليوم ÷ ٨) <small>دون أي مضاعفة تلقائية للساعات الإضافية</small></p></div></div>
    </> : <div className="card"><EmptyState title="ابدأ بتحديد موقع وفترة زمنية" description="سيظهر كشف الأجور التفصيلي هنا." /></div>}
  </div>;
}
