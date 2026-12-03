import ExcelJS from 'exceljs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = resolve(root, 'examples');
await mkdir(directory, { recursive: true });
const headers = ['رقم العامل', 'اسم العامل', 'صفة العامل', 'أجرة اليوم الواحد', 'الحالة'];
const rows = [
  ['W-249', 'إبراهيم سالم حسن', 'بنّاء', 50000, 'نشط'],
  ['W-250', 'محمد كريم صالح', 'نجّار', 55000, 'نشط'],
  ['W-251', 'علي فاضل ناصر', 'كهربائي', 65000, 'نشط'],
  ['W-252', 'حسن عباس محمود', 'عامل مساعد', 35000, 'نشط'],
  ['W-253', 'مصطفى هاشم جاسم', 'سبّاك', 60000, 'غير نشط']
];
const csvCell = value => /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
const csv = String.fromCharCode(0xfeff) + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
await writeFile(resolve(directory, 'workers-import.csv'), csv, 'utf8');
const book = new ExcelJS.Workbook();
book.creator = 'رَصد — بيانات تجريبية';
const sheet = book.addWorksheet('عمال للتجربة');
sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
sheet.addRow(headers); sheet.addRows(rows);
[18, 34, 21, 25, 18].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
sheet.getColumn(4).numFmt = '#,##0';
sheet.eachRow((row, index) => {
  row.height = 28;
  row.eachCell(cell => {
    cell.font = { name: 'Arial', size: 12, ...(index === 1 ? { bold: true, color: { argb: 'FFFFFFFF' } } : {}) };
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
    if (index === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF112437' } };
    else if (index % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F7F3' } };
  });
});
sheet.autoFilter = 'A1:E1';
await book.xlsx.writeFile(resolve(directory, 'workers-import.xlsx'));
console.log('Created Arabic CSV and Excel sample files (five new worker IDs).');
