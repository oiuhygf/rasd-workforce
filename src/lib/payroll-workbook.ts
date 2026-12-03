import type ExcelJS from 'exceljs';
import type { PayrollReport } from '../types';
import { WEEKLY_FORM_COLUMNS, weeklyFormPages, weeklyFormTitle } from './weekly-form';

const thin: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF000000' } };
const outer: Partial<ExcelJS.Border> = { style: 'medium', color: { argb: 'FF000000' } };
const moneyFormat = (value: number) => Number.isInteger(value) ? '#,##0' : '#,##0.##';
const formFont: Partial<ExcelJS.Font> = { name: 'Times New Roman', size: 9, color: { argb: 'FF000000' }, bold: false };

function gridBorder(column: number): Partial<ExcelJS.Borders> {
  return {
    top: thin,
    bottom: thin,
    left: column === 8 ? outer : thin,
    right: column === 1 ? outer : thin
  };
}

export async function createSitePayrollWorkbook(report: PayrollReport) {
  const imported = await import('exceljs');
  const book = new imported.default.Workbook();
  book.creator = report.companyName;
  book.created = new Date(report.generatedAt);
  book.title = 'كشف الأجور الأسبوعي';
  book.subject = report.site?.name || 'كشف أجور الموقع';
  const sheet = book.addWorksheet('كشف الأجور الأسبوعي');
  sheet.views = [{ rightToLeft: true, showGridLines: false, state: 'normal' }];
  sheet.properties.defaultRowHeight = 22.45;
  sheet.columns = WEEKLY_FORM_COLUMNS.map(column => ({ width: Math.round(((column.widthMm * 96 / 25.4 - 5) / 7) * 100) / 100 }));
  sheet.pageSetup = {
    paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
    horizontalCentered: false, verticalCentered: false, blackAndWhite: true, pageOrder: 'downThenOver',
    margins: { top: 19 / 25.4, bottom: 15 / 25.4, left: 6.5 / 25.4, right: 15.5 / 25.4, header: 0, footer: 0 }
  };
  const pages = weeklyFormPages(report.rows);
  for (const [pageIndex, page] of pages.entries()) {
    const titleRow = pageIndex * 31 + 1;
    const headerRow = titleRow + 2;
    const firstWorkerRow = titleRow + 3;
    const lastWorkerRow = firstWorkerRow + 24;
    const totalRow = titleRow + 28;
    const footerRow = titleRow + 30;
    sheet.mergeCells(titleRow, 1, titleRow, 8);
    const title = sheet.getCell(titleRow, 1);
    title.value = weeklyFormTitle(report);
    title.font = { ...formFont, size: 9 };
    title.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl', shrinkToFit: true };
    sheet.getRow(titleRow).height = 17;
    sheet.getRow(titleRow + 1).height = 6.24;
    sheet.getRow(headerRow).height = 46.77;
    WEEKLY_FORM_COLUMNS.forEach((column, index) => {
      const cell = sheet.getCell(headerRow, index + 1);
      cell.value = column.key === 'dailyWage' ? 'مقدار اجر\nاليوم الواحد' : column.key === 'workingDays' ? 'عدد ايام\nالعمل' : column.label;
      cell.font = formFont;
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true, readingOrder: 'rtl' };
      cell.border = { ...gridBorder(index + 1), top: outer };
    });
    page.lines.forEach(({ serial, worker }, lineIndex) => {
      const rowNumber = firstWorkerRow + lineIndex;
      const row = sheet.getRow(rowNumber);
      row.height = 22.45;
      const values = [serial, worker?.name || '', worker?.trade || '', worker?.dailyWage ?? '', worker?.workingDays ?? '', worker?.totalWages ?? '', '', ''];
      values.forEach((value, index) => {
        const column = index + 1;
        const cell = sheet.getCell(rowNumber, column);
        cell.value = value;
        cell.font = { ...formFont, size: [1, 4, 5, 6].includes(column) ? 9.5 : 9 };
        cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: [1, 4, 5, 6].includes(column) ? 'ltr' : 'rtl', shrinkToFit: column === 2 || column === 3 };
        cell.border = gridBorder(column);
        if (column === 1) cell.numFmt = '0';
        if (column === 5) cell.numFmt = Number.isInteger(worker?.workingDays) ? '0' : '0.###';
        if (column === 4 || column === 6) cell.numFmt = moneyFormat(column === 4 ? worker?.dailyWage ?? 0 : worker?.totalWages ?? 0);
      });
      if (worker) {
        sheet.getCell(rowNumber, 5).note = `إجمالي ساعات العامل في الموقع: ${worker.totalHours}. عدد الأيام محفوظ بالقيمة الأصلية دون تقريب؛ العرض حتى ثلاث منازل عشرية فقط.`;
        if (worker.rateVaries) sheet.getCell(rowNumber, 4).note = 'الأجرة المعروضة متوسط مرجّح بسبب تغيّر الأجرة خلال الفترة؛ مجموع الأجر يحافظ على الأجور التاريخية المثبّتة في السجلات.';
      }
    });
    sheet.getRow(totalRow).height = 24.09;
    sheet.mergeCells(totalRow, 3, totalRow, 7);
    const totalCells = [sheet.getCell(totalRow, 1), sheet.getCell(totalRow, 2), sheet.getCell(totalRow, 3), sheet.getCell(totalRow, 8)];
    totalCells.forEach(cell => { cell.font = formFont; cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' }; });
    sheet.getCell(totalRow, 1).border = { top: thin, bottom: outer, right: outer, left: thin };
    sheet.getCell(totalRow, 2).value = 'المجموع الكلي';
    sheet.getCell(totalRow, 2).border = { top: thin, bottom: outer, right: thin, left: thin };
    sheet.getCell(totalRow, 2).font = { ...formFont, bold: true };
    sheet.getCell(totalRow, 3).border = { top: thin, bottom: outer, right: thin, left: thin };
    const total = sheet.getCell(totalRow, 8);
    total.value = { formula: `SUM(F${firstWorkerRow}:F${lastWorkerRow})`, result: page.totalWages };
    total.numFmt = moneyFormat(page.totalWages);
    total.font = { ...formFont, size: 9.5 };
    total.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'ltr' };
    total.border = { top: thin, bottom: outer, left: outer, right: thin };
    sheet.getRow(footerRow - 1).height = 28.35;
    sheet.mergeCells(footerRow, 1, footerRow, 4);
    sheet.mergeCells(footerRow, 5, footerRow, 6);
    sheet.mergeCells(footerRow, 7, footerRow, 8);
    sheet.getRow(footerRow).height = 17;
    sheet.getCell(footerRow, 1).value = 'توقيع مهندس الموقع :';
    sheet.getCell(footerRow, 7).value = 'رئيس القسم:';
    for (const column of [1, 5, 7]) {
      const cell = sheet.getCell(footerRow, column);
      cell.font = { ...formFont, size: 8 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
    }
    if (pageIndex < pages.length - 1) sheet.getRow(footerRow).addPageBreak();
  }
  sheet.pageSetup.printArea = `A1:H${pages.length * 31}`;
  const info = book.addWorksheet('بيانات التقرير');
  info.views = [{ rightToLeft: true }];
  info.columns = [{ width: 35 }, { width: 95 }];
  info.addRows([
    ['الشركة', report.companyName], ['الموقع', report.site?.name || 'الموقع'],
    ['من تاريخ', report.start], ['إلى تاريخ', report.end], ['حالة السجلات', 'المعتمدة فقط'],
    ['عدد العمال في الكشف', report.workerCount], ['عدد أوراق الفورمة', pages.length], ['الأسطر في كل ورقة', 25],
    ['إجمالي ساعات العمل', report.totalHours], ['إجمالي أيام العمل', report.workingDays],
    ['إجمالي الكشف بجميع أوراقه', report.totalWages], ['العملة', 'دينار عراقي'],
    ['طريقة احتساب الأيام', 'إجمالي ساعات الموقع ÷ 8، دون تقريب القيمة المحفوظة'],
    ['طريقة احتساب الأجور', 'مجموع (الساعات × أجرة اليوم المثبّتة عند التسجيل ÷ 8)'],
    ['إجمالي الورقة', 'المجموع في كل ورقة يخص العمال المدرجين فيها فقط؛ جمع مجاميع الأوراق يساوي إجمالي الكشف الكامل.'],
    ['التوقيعات', 'خانات اسم وتوقيع المسلم والمستلم وتوقيع مهندس الموقع ورئيس القسم متروكة للتعبئة اليدوية.'],
    ['وقت الإصدار', report.generatedAt]
  ]);
  info.getColumn(2).alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
  info.eachRow(row => { row.height = 27; row.font = { name: 'Arial', size: 11 }; row.getCell(1).font = { name: 'Arial', size: 11, bold: true }; });
  info.getCell('B10').numFmt = Number.isInteger(report.workingDays) ? '0' : '0.###';
  info.getCell('B11').numFmt = moneyFormat(report.totalWages);
  info.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printArea: `A1:B${info.rowCount}`, margins: { top: 0.5, bottom: 0.5, left: 0.4, right: 0.4, header: 0, footer: 0 } };
  return book;
}
