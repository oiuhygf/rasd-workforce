import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import { formDate, formDays, weeklyFormPages, weeklyFormTitle, WEEKLY_FORM_COLUMNS } from '../../src/lib/weekly-form';
import { createSitePayrollWorkbook } from '../../src/lib/payroll-workbook';
import type { PayrollReport, PayrollRow } from '../../src/types';
import { configureTestSupervisor, signInAdmin } from './auth-helpers';
test.beforeAll(async ({ request }) => { await configureTestSupervisor(request); });

function worker(index: number, hours = 8): PayrollRow {
  return { workerId: `form-${index}`, name: `عامل تجريبي ${index}`, trade: 'نجّار', dailyWage: 40000, totalHours: hours, workingDays: hours / 8, totalWages: hours * 5000, sites: ['الموقع التجريبي'] };
}
function report(rows: PayrollRow[]): PayrollReport {
  return { rows, site: { id: 'form-site', code: 'FORM-01', name: 'الموقع التجريبي', location: 'بغداد' }, start: '2026-11-27', end: '2026-12-03', workerCount: rows.length, totalHours: rows.reduce((sum, row) => sum + row.totalHours, 0), workingDays: rows.reduce((sum, row) => sum + row.workingDays, 0), totalWages: rows.reduce((sum, row) => sum + row.totalWages, 0), pendingCount: 0, generatedAt: '2026-12-01T10:00:00.000Z', companyName: 'منشأة تجريبية' };
}

test('form has the exact eight reference columns in RTL logical order', () => {
  expect(WEEKLY_FORM_COLUMNS.map(column => column.label)).toEqual(['ت', 'الاسم الثلاثي', 'صفة العمل', 'مقدار اجر اليوم الواحد', 'عدد ايام العمل', 'مجموع الاجر', 'اسم وتوقيع المسلم', 'اسم وتوقيع المستلم']);
  expect(WEEKLY_FORM_COLUMNS.reduce((sum, column) => sum + column.widthMm, 0)).toBeCloseTo(188, 5);
});

test('form always has 25 rows and fills unused lines without duplicating workers', () => {
  const rows = Array.from({ length: 26 }, (_, index) => worker(index));
  const pages = weeklyFormPages(rows);
  expect(pages).toHaveLength(2); expect(pages.every(page => page.lines.length === 25)).toBe(true);
  expect(pages[1].lines[0].serial).toBe(26); expect(pages[1].lines[1].worker).toBeNull();
  expect(pages.flatMap(page => page.lines).filter(line => line.worker)).toHaveLength(26);
  expect(pages.reduce((sum, page) => sum + page.totalWages, 0)).toBe(26 * 40000);
  const empty = weeklyFormPages([]); expect(empty).toHaveLength(1); expect(empty[0].lines.every(line => line.worker === null)).toBe(true); expect(empty[0].totalWages).toBe(0);
});

test('form displays up to three decimal places without changing payroll values', () => {
  expect(formDays(1)).toBe('1'); expect(formDays(4.25)).toBe('4.25'); expect(formDays(2.125)).toBe('2.125'); expect(formDays(1.325)).toBe('1.325');
  const row = worker(1, 10.75); expect(formDays(row.workingDays)).toBe('1.344');
  expect(row.workingDays).toBe(1.34375); expect(row.totalWages).toBe(53750);
  expect(weeklyFormPages([row])[0].totalWages).toBe(53750);
});

test('form title uses the selected site and the reference date style without copying worker data', () => {
  const source = report([worker(1)]);
  expect(formDate(source.start)).toBe('27/11'); expect(formDate(source.end)).toBe('3/12');
  expect(weeklyFormTitle(source)).toBe('اجور العمال النجارين في مشروع الموقع التجريبي للفترة من 27/11 الى 3/12');
  source.rows.push({ ...worker(2), trade: 'كهربائي' });
  expect(weeklyFormTitle(source)).toContain('اجور العمال العاملين');
  source.site!.name = 'مشروع بوابة بغداد'; expect(weeklyFormTitle(source)).not.toContain('مشروع مشروع');
});

test('Excel keeps the template layout, raw days, signature blanks, and exact page totals', async () => {
  const input = report(Array.from({ length: 26 }, (_, index) => worker(index, index === 0 ? 10.75 : 8)));
  const book = await createSitePayrollWorkbook(input);
  const loaded = new ExcelJS.Workbook(); await loaded.xlsx.load(await book.xlsx.writeBuffer());
  const sheet = loaded.worksheets[0];
  expect(sheet.views[0].rightToLeft).toBe(true); expect(sheet.views[0].showGridLines).toBe(false);
  for (const row of [3, 4, 19, 20, 28]) {
    for (let column = 1; column <= 8; column++) {
      const border = sheet.getCell(row, column).border;
      expect(border.left?.style).toBeTruthy(); expect(border.right?.style).toBeTruthy();
      expect(border.top?.style).toBeTruthy(); expect(border.bottom?.style).toBeTruthy();
    }
  }
  expect(sheet.getCell('B29').border.top?.style).toBe('thin'); expect(sheet.getCell('H29').border.top?.style).toBe('thin');
  expect(sheet.getCell('E4').value).toBe(1.34375); expect(sheet.getCell('E4').numFmt).toBe('0.###'); expect(sheet.getCell('F4').value).toBe(53750);
  expect(sheet.getCell('E5').numFmt).toBe('0'); expect(sheet.getCell('D4').numFmt).toBe('#,##0'); expect(sheet.getCell('H29').numFmt).toBe('#,##0');
  expect((book.worksheets[0] as any).rowBreaks.map((item: any) => item.id)).toEqual([31]);
  for (const address of ['G4', 'H4', 'G35', 'H35']) expect(String(sheet.getCell(address).value || '')).toBe('');
  expect(sheet.getCell('B29').value).toBe('المجموع الكلي'); expect(sheet.getCell('H29').formula).toBe('SUM(F4:F28)');
  expect(Number(sheet.getCell('H29').result) + Number(sheet.getCell('H60').result)).toBe(input.totalWages);
  expect(sheet.getCell('A31').value).toBe('توقيع مهندس الموقع :'); expect(sheet.getCell('G31').value).toBe('رئيس القسم:');
  expect(sheet.getCell('F36').value || '').toBe(''); expect(sheet.pageSetup.printArea).toBe('A1:H62');
  expect(sheet.model.merges).toContain('A1:H1'); expect(sheet.model.merges).toContain('C29:G29');
  expect(loaded.worksheets[1].getCell('B11').value).toBe(input.totalWages);
  expect(loaded.worksheets[1].pageSetup.printArea).toBe('A1:B17'); expect(loaded.worksheets[1].pageSetup.fitToWidth).toBe(1); expect(loaded.worksheets[1].pageSetup.fitToHeight).toBe(1);
});

test('weekly form scrolls inside its viewport without overflowing a mobile page', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); await page.goto('http://127.0.0.1:3100/reports'); await signInAdmin(page);
  await expect(page.locator('.weekly-form-table').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const viewport = await page.locator('.weekly-form-viewport').evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(viewport.scroll).toBeGreaterThan(viewport.width);
  expect(await page.locator('.weekly-form-table').first().locator('tbody tr').count()).toBe(25);
  const grid = await page.locator('.weekly-form-table').first().evaluate(table => {
    const targets = [...table.querySelectorAll('thead th, tbody tr:first-child td, tbody tr:nth-child(16) td, tbody tr:nth-child(17) td, tbody tr:last-child td')];
    return targets.map(cell => { const style = getComputedStyle(cell); return [style.borderLeftWidth, style.borderRightWidth, style.borderTopWidth, style.borderBottomWidth].map(Number.parseFloat); });
  });
  expect(grid.every(cell => cell.every(width => width > 0))).toBe(true);
  const widths = await page.locator('.weekly-form-table').first().locator('thead th').evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().width));
  expect(Math.abs(widths[3] - widths[4])).toBeLessThan(1);
  await context.close();
});
