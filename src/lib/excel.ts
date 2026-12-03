import type { PaymentBalances, PayrollPayment, PayrollReport, Worker } from '../types';
import { paymentBalanceLabels, paymentMethods } from './payment-format';

type Column = { header: string; key: string; width: number; numFmt?: string };
async function workbook() { const imported = await import('exceljs'); return new imported.default.Workbook(); }
async function download(book: Awaited<ReturnType<typeof workbook>>, filename: string) {
  const buffer = await book.xlsx.writeBuffer();
  const blob = new Blob([buffer as unknown as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.hidden = true; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
function styleSheet(sheet: import('exceljs').Worksheet, columns: Column[]) {
  sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }]; sheet.columns = columns;
  columns.forEach((column, index) => { if (column.numFmt) sheet.getColumn(index + 1).numFmt = column.numFmt; });
  sheet.getRow(1).height = 30;
  sheet.getRow(1).eachCell(cell => { cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial', size: 11 }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF112437' } }; cell.alignment = { horizontal: 'right', vertical: 'middle' }; });
  sheet.eachRow((row, index) => { if (index > 1) { row.height = 25; row.eachCell(cell => { cell.font = { name: 'Arial', size: 11 }; cell.alignment = { horizontal: 'right', vertical: 'middle' }; if (index % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F6F4' } }; }); } });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  sheet.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true };
}
export async function exportWorkers(workers: Worker[]) {
  const book = await workbook(); const sheet = book.addWorksheet('دليل العمال');
  const cols: Column[] = [{ header: 'رقم العامل', key: 'code', width: 18 }, { header: 'اسم العامل', key: 'name', width: 33 }, { header: 'صفة العامل', key: 'trade', width: 22 }, { header: 'أجرة اليوم الواحد', key: 'dailyWage', width: 24, numFmt: '#,##0.##' }, { header: 'الحالة', key: 'status', width: 16 }];
  sheet.columns = cols; workers.forEach(w => sheet.addRow({ ...w, status: w.active ? 'نشط' : 'غير نشط' })); styleSheet(sheet, cols);
  await download(book, 'rasd-workers.xlsx');
}
export async function exportWorkerTemplate() {
  const book = await workbook(); const sheet = book.addWorksheet('قالب استيراد العمال');
  const cols: Column[] = [{ header: 'رقم العامل', key: 'code', width: 18 }, { header: 'اسم العامل', key: 'name', width: 33 }, { header: 'صفة العامل', key: 'trade', width: 22 }, { header: 'أجرة اليوم الواحد', key: 'dailyWage', width: 24 }, { header: 'الحالة', key: 'status', width: 16 }];
  sheet.columns = cols; sheet.addRow({ code: 'W-249', name: 'مثال: أحمد علي محمود', trade: 'بنّاء', dailyWage: 50000, status: 'نشط' }); styleSheet(sheet, cols);
  await download(book, 'rasd-workers-template.xlsx');
}
export async function exportPayroll(report: PayrollReport, crossSite = false) {
  if (!crossSite) {
    const { createSitePayrollWorkbook } = await import('./payroll-workbook');
    const book = await createSitePayrollWorkbook(report);
    const fileScope = (report.site?.code || 'site').replace(/[^a-zA-Z0-9_-]/g, '') || 'site';
    await download(book, `rasd-payroll-${fileScope}-${report.start}.xlsx`);
    return;
  }
  const book = await workbook(); book.creator = report.companyName; book.created = new Date();
  const sheet = book.addWorksheet('ملخص العمال');
  const columns: Column[] = [
    { header: 'اسم العامل', key: 'name', width: 32 }, { header: 'صفة العامل', key: 'trade', width: 20 }, { header: 'المواقع', key: 'siteNames', width: 44 }, { header: 'إجمالي الساعات', key: 'totalHours', width: 20, numFmt: '0.##' }, { header: 'عدد أيام العمل', key: 'workingDays', width: 20, numFmt: '0.00' }, { header: 'مجموع الأجور', key: 'totalWages', width: 24, numFmt: '#,##0.##' }
  ];
  sheet.columns = columns;
  report.rows.forEach(row => sheet.addRow({ ...row, siteNames: row.sites.join('، ') }));
  const total = sheet.addRow({ name: 'الإجمالي العام', totalHours: report.totalHours, workingDays: report.workingDays, totalWages: report.totalWages });
  styleSheet(sheet, columns); total.font = { bold: true, name: 'Arial', size: 12 }; total.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDFF3EA' } };
  sheet.headerFooter.oddHeader = `&R${report.companyName}&Cملخص العمال عبر المواقع`;
  sheet.headerFooter.oddFooter = `&R${report.start} — ${report.end}&Lصفحة &P من &N`;
  sheet.pageSetup.printTitlesRow = '1:1';
  const info = book.addWorksheet('بيانات التقرير'); info.views = [{ rightToLeft: true }]; info.columns = [{ width: 28 }, { width: 65 }];
  info.addRows([['الشركة', report.companyName], ['الموقع', 'جميع المواقع'], ['من تاريخ', report.start], ['إلى تاريخ', report.end], ['حالة السجلات', 'المعتمدة فقط'], ['طريقة احتساب الأيام', 'إجمالي ساعات الموقع ÷ 8'], ['طريقة احتساب الأجور', 'مجموع (الساعات × أجرة اليوم المثبتة عند التسجيل ÷ 8)'], ['وقت الإصدار', report.generatedAt]]);
  await download(book, `rasd-payroll-all-workers-${report.start}.xlsx`);
}
export async function exportPaymentBalances(balances: PaymentBalances, companyName: string) {
  const book = await workbook(); book.creator = companyName; book.created = new Date();
  const sheet = book.addWorksheet('أرصدة صرف الرواتب');
  const cols: Column[] = [{ header: 'رقم العامل', key: 'code', width: 18 }, { header: 'اسم العامل', key: 'name', width: 32 }, { header: 'الصفة', key: 'trade', width: 24 }, { header: 'أيام العمل', key: 'workingDays', width: 16, numFmt: '0.###' }, { header: 'الاستحقاق المعتمد', key: 'earned', width: 24, numFmt: '#,##0.00' }, { header: 'المصروف', key: 'paid', width: 24, numFmt: '#,##0.00' }, { header: 'المتبقي', key: 'balance', width: 24, numFmt: '#,##0.00' }, { header: 'فرق يحتاج مراجعة', key: 'excess', width: 22, numFmt: '#,##0.00' }, { header: 'حالة الصرف', key: 'statusLabel', width: 22 }];
  sheet.columns = cols; balances.rows.forEach(row => sheet.addRow({ ...row, statusLabel: paymentBalanceLabels[row.status] }));
  const total = sheet.addRow({ name: 'الإجمالي العام', earned: balances.earned, paid: balances.paid, balance: balances.balance, excess: balances.excess }); styleSheet(sheet, cols); total.font = { name: 'Arial', bold: true, size: 12 }; sheet.pageSetup.orientation = 'landscape'; sheet.pageSetup.printTitlesRow = '1:1';
  const info = book.addWorksheet('بيانات الكشف'); info.views = [{ rightToLeft: true }]; info.columns = [{ width: 28 }, { width: 90 }];
  info.addRows([['الشركة', companyName], ['الموقع', balances.site.name], ['من تاريخ الاستحقاق', balances.start], ['إلى تاريخ الاستحقاق', balances.end], ['العملة', 'دينار عراقي'], ['المحتسب', 'الحضور المعتمد والدفعات المسجلة غير الملغاة فقط؛ تشمل السجلات المؤرشفة'], ['الفترات المتداخلة', 'يُحتسب المصروف حسب أيام العمل الفعلية المخصّصة لكل دفعة، لا حسب عنوان الفترة'], ['وقت الاستخراج', balances.generatedAt]]);
  await download(book, `rasd-payment-balances-${balances.start}.xlsx`);
}
export async function exportPaymentJournal(records: PayrollPayment[], scope: { start: string; end: string; companyName: string }) {
  const book = await workbook(); book.creator = scope.companyName; book.created = new Date();
  const sheet = book.addWorksheet('سجل سندات الصرف');
  const cols: Column[] = [{ header: 'رقم السند', key: 'receiptNumber', width: 25 }, { header: 'تاريخ الصرف', key: 'paymentDate', width: 18 }, { header: 'الموقع عند الصرف', key: 'siteName', width: 30 }, { header: 'بداية الاستحقاق', key: 'start', width: 18 }, { header: 'نهاية الاستحقاق', key: 'end', width: 18 }, { header: 'عدد العمال', key: 'workers', width: 15 }, { header: 'المبلغ الكامل — د.ع', key: 'amount', width: 25, numFmt: '#,##0.00' }, { header: 'طريقة الصرف', key: 'methodLabel', width: 22 }, { header: 'مرجع الصرف', key: 'reference', width: 26 }, { header: 'الحالة', key: 'statusLabel', width: 18 }, { header: 'مسؤول التسجيل', key: 'issuedByName', width: 27 }, { header: 'ملاحظات الصرف', key: 'note', width: 45 }, { header: 'سبب الإلغاء', key: 'voidReason', width: 45 }, { header: 'أُلغي بواسطة', key: 'voidedByName', width: 25 }, { header: 'وقت الإلغاء', key: 'voidedAt', width: 28 }];
  sheet.columns = cols; records.forEach(record => sheet.addRow({ ...record, workers: record.items.length, methodLabel: paymentMethods[record.method], statusLabel: record.status === 'recorded' ? 'مسجّل' : 'ملغى' })); styleSheet(sheet, cols); sheet.pageSetup.orientation = 'landscape'; sheet.pageSetup.printTitlesRow = '1:1';
  const items = book.addWorksheet('تفاصيل العمال في السندات'); const itemCols: Column[] = [{ header: 'رقم السند', key: 'receiptNumber', width: 25 }, { header: 'الموقع', key: 'siteName', width: 30 }, { header: 'رقم العامل', key: 'workerCode', width: 18 }, { header: 'اسم العامل عند الصرف', key: 'workerName', width: 32 }, { header: 'الصفة', key: 'trade', width: 24 }, { header: 'استحقاق فترة السند', key: 'earned', width: 24, numFmt: '#,##0.00' }, { header: 'المصروف قبله', key: 'paidBefore', width: 24, numFmt: '#,##0.00' }, { header: 'دفعة هذا السند', key: 'amount', width: 24, numFmt: '#,##0.00' }, { header: 'المتبقي بعد السند', key: 'remainingAfter', width: 24, numFmt: '#,##0.00' }, { header: 'حالة السند', key: 'statusLabel', width: 20 }];
  items.columns = itemCols; records.forEach(record => record.items.forEach(item => items.addRow({ ...item, receiptNumber: record.receiptNumber, siteName: record.siteName, statusLabel: record.status === 'recorded' ? 'مسجّل' : 'ملغى' }))); styleSheet(items, itemCols); items.pageSetup.orientation = 'landscape'; items.pageSetup.printTitlesRow = '1:1';
  const info = book.addWorksheet('بيانات السجل'); info.views = [{ rightToLeft: true }]; info.columns = [{ width: 32 }, { width: 100 }];
  const sum = (status: PayrollPayment['status']) => records.filter(record => record.status === status).reduce((total, record) => total + Math.round(record.amount * 100), 0) / 100;
  info.addRows([['الشركة الحالية', scope.companyName], ['بداية تصفية أيام الاستحقاق', scope.start], ['نهاية تصفية أيام الاستحقاق', scope.end], ['عدد السندات', records.length], ['إجمالي السندات غير الملغاة — د.ع', sum('recorded')], ['إجمالي السندات الملغاة — د.ع', sum('voided')], ['نطاق المبالغ', 'مبلغ السند كامل؛ قد يغطي أيام عمل خارج نطاق التصفية. لا تجمع سندات صادرات متداخلة دون إزالة تكرار رقم السند.'], ['الأرصدة التفصيلية', 'لقطة وقت إصدار السند وليست رصيد العامل الحالي. السندات الملغاة محفوظة للتدقيق ولا تُحتسب ضمن المصروف.'], ['تنبيه', 'السجل يوثّق صرفاً ولا ينفّذ أي تحويل أو استرجاع مالي.'], ['وقت الاستخراج', new Date().toISOString()]]); info.getColumn(2).numFmt = '#,##0.00';
  await download(book, `rasd-payment-journal-${scope.start}.xlsx`);
}
export async function readWorkerFile(file: File): Promise<{ rows: Omit<Worker, 'id'>[]; errors: string[] }> {
  if (file.size > 3 * 1024 * 1024) throw new Error('حجم الملف يجب ألا يتجاوز ٣ ميغابايت.');
  let raw: unknown[][];
  if (/\.csv$/i.test(file.name)) {
    const papa = await import('papaparse'); const content = await file.text();
    raw = papa.default.parse<unknown[]>(content, { skipEmptyLines: true }).data;
  } else if (/\.xlsx$/i.test(file.name)) {
    const book = await workbook(); await book.xlsx.load(await file.arrayBuffer());
    const sheet = book.worksheets[0]; if (!sheet) throw new Error('الملف لا يحتوي على أوراق عمل.');
    if (sheet.rowCount > 1001 || sheet.columnCount > 30) throw new Error('الحد الأقصى ١٠٠٠ عامل و٣٠ عموداً في الملف.');
    raw = []; sheet.eachRow(row => { const values = row.values as unknown[]; raw.push(values.slice(1).map(value => value && typeof value === 'object' ? 'text' in value ? String((value as { text: unknown }).text) : '' : value)); });
  } else throw new Error('يرجى اختيار ملف بصيغة Excel (.xlsx) أو CSV.');
  if (raw.length > 1001) throw new Error('الحد الأقصى للاستيراد ١٠٠٠ عامل في المرة الواحدة.');
  const headers = (raw[0] || []).map(value => String(value ?? '').trim().toLowerCase());
  const index = (...names: string[]) => headers.findIndex(header => names.includes(header));
  const keys = { code: index('رقم العامل', 'worker id', 'code', 'id'), name: index('اسم العامل', 'الاسم الكامل', 'full name', 'name'), trade: index('صفة العامل', 'الصفة', 'trade', 'role'), dailyWage: index('أجرة اليوم الواحد', 'الأجر اليومي', 'daily wage', 'dailywage'), active: index('الحالة', 'active status', 'active') };
  if ([keys.code, keys.name, keys.trade, keys.dailyWage].some(value => value < 0)) throw new Error('أعمدة مطلوبة مفقودة. استخدم القالب المتاح لضمان صحة التنسيق.');
  const errors: string[] = []; const rows: Omit<Worker, 'id'>[] = []; const seen = new Set<string>();
  raw.slice(1).forEach((values, i) => {
    if (!values.some(value => String(value ?? '').trim())) return;
    const code = String(values[keys.code] ?? '').trim(); const name = String(values[keys.name] ?? '').trim(); const trade = String(values[keys.trade] ?? '').trim();
    const wageText = String(values[keys.dailyWage] ?? '').replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0));
    const dailyWage = Number(wageText.replace(/[,٬\s]/g, ''));
    const state = keys.active < 0 ? 'نشط' : String(values[keys.active] ?? 'نشط').trim().toLowerCase();
    if (!code || code.length > 30 || name.length < 3 || name.length > 150 || trade.length < 2 || trade.length > 80 || !Number.isInteger(dailyWage) || dailyWage <= 0 || dailyWage > 100_000_000) { errors.push(`الصف ${i + 2}: تحقق من الرقم والاسم والصفة والأجر اليومي.`); return; }
    if (seen.has(code)) { errors.push(`الصف ${i + 2}: رقم العامل ${code} مكرر في الملف.`); return; }
    seen.add(code); rows.push({ code, name, trade, dailyWage, active: !['غير نشط', 'متوقف', 'false', '0', 'inactive'].includes(state) });
  });
  return { rows, errors };
}
