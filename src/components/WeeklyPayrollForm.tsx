import '@fontsource/noto-naskh-arabic/arabic-400.css';
import { money, number } from '../lib/format';
import { formDays, WEEKLY_FORM_COLUMNS, weeklyFormPages, weeklyFormTitle } from '../lib/weekly-form';
import type { PayrollReport } from '../types';

export function WeeklyPayrollForm({ report }: { report: PayrollReport }) {
  const pages = weeklyFormPages(report.rows);
  const title = weeklyFormTitle(report);
  return <>
    <div className="weekly-form-viewport">
      <div className="weekly-form-stack">
        {pages.map(page => <div className="weekly-form-sheet-shell" key={page.number}>
          <div className="weekly-form-page-meta no-print"><span>الورقة <bdi>{page.number}</bdi> من <bdi>{page.count}</bdi></span><span><bdi>{page.workerCount}</bdi> عامل · إجمالي هذه الورقة <strong><bdi>{money(page.totalWages)}</bdi> د.ع</strong></span></div>
          <article className="weekly-form-sheet" aria-label={`فورمة أجور الموقع — الورقة ${page.number}`}>
            <h2 className="weekly-form-title">{title}</h2>
            <table className="weekly-form-table" aria-label="فورمة الأجور الأسبوعية">
              <colgroup>{WEEKLY_FORM_COLUMNS.map(column => <col key={column.key} style={{ width: `${column.widthMm / 188 * 100}%` }} />)}</colgroup>
              <thead><tr>{WEEKLY_FORM_COLUMNS.map(column => <th key={column.key} scope="col">{column.key === 'dailyWage' ? <>مقدار اجر<br />اليوم الواحد</> : column.key === 'workingDays' ? <>عدد ايام<br />العمل</> : column.label}</th>)}</tr></thead>
              <tbody>{page.lines.map(({ serial, worker }, index) => <tr key={serial} className={!worker ? 'weekly-form-blank-row' : undefined}>
                <td className="weekly-form-number">{serial}</td>
                <td className="weekly-form-name" title={worker?.name}><span style={worker && worker.name.length > 45 ? { fontSize: worker.name.length > 75 ? '6.5pt' : '7.5pt' } : undefined}>{worker?.name || ''}</span></td>
                <td className="weekly-form-trade">{worker?.trade || ''}</td>
                <td className="weekly-form-number">{worker ? money(worker.dailyWage) : ''}</td>
                <td className="weekly-form-number">{worker ? formDays(worker.workingDays) : ''}</td>
                <td className="weekly-form-number">{worker ? money(worker.totalWages) : ''}</td>
                <td className="weekly-form-signature" aria-label={worker ? `اسم وتوقيع المسلم للعامل ${worker.name}` : undefined} />
                <td className="weekly-form-signature" aria-label={worker ? `اسم وتوقيع المستلم للعامل ${worker.name}` : undefined} />
              </tr>)}</tbody>
              <tfoot><tr><td /><th scope="row">المجموع الكلي</th><td colSpan={5} /><td className="weekly-form-number weekly-form-total" data-page-total={page.totalWages}>{money(page.totalWages)}</td></tr></tfoot>
            </table>
            <div className="weekly-form-signatures"><span>توقيع مهندس الموقع :</span><span /><span>رئيس القسم:</span></div>
          </article>
        </div>)}
      </div>
    </div>
    <div className="weekly-form-grand-total no-print"><span>إجمالي الكشف بجميع أوراقه <small><bdi>{number(report.workerCount)}</bdi> عامل · <bdi>{pages.length}</bdi> ورقة</small></span><strong><bdi>{money(report.totalWages)}</bdi><span>د.ع</span></strong></div>
    {pages.length > 1 && <p className="weekly-form-pagination-note no-print">كل ورقة تتضمن 25 سطراً وإجمالي العمال الظاهرين فيها فقط؛ إجمالي الكشف الكامل ظاهر أعلاه وفي ورقة «بيانات التقرير» داخل ملف Excel.</p>}
  </>;
}
