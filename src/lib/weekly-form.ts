import type { PayrollReport, PayrollRow } from '../types';

export const WEEKLY_FORM_ROWS = 25;
export const WEEKLY_FORM_COLUMNS = [
  { key: 'serial', label: 'ت', widthMm: 9.4 },
  { key: 'name', label: 'الاسم الثلاثي', widthMm: 41.6 },
  { key: 'trade', label: 'صفة العمل', widthMm: 19.2 },
  { key: 'dailyWage', label: 'مقدار اجر اليوم الواحد', widthMm: 18 },
  { key: 'workingDays', label: 'عدد ايام العمل', widthMm: 18 },
  { key: 'totalWages', label: 'مجموع الاجر', widthMm: 21.4 },
  { key: 'payer', label: 'اسم وتوقيع المسلم', widthMm: 30.4 },
  { key: 'recipient', label: 'اسم وتوقيع المستلم', widthMm: 30 }
] as const;

export interface WeeklyFormLine { serial: number; worker: PayrollRow | null }
export interface WeeklyFormPage { number: number; count: number; lines: WeeklyFormLine[]; workerCount: number; totalHours: number; totalWages: number }

export function weeklyFormPages(workers: PayrollRow[]): WeeklyFormPage[] {
  const count = Math.max(1, Math.ceil(workers.length / WEEKLY_FORM_ROWS));
  return Array.from({ length: count }, (_, index) => {
    const offset = index * WEEKLY_FORM_ROWS;
    const rows = workers.slice(offset, offset + WEEKLY_FORM_ROWS);
    return {
      number: index + 1,
      count,
      lines: Array.from({ length: WEEKLY_FORM_ROWS }, (_, line) => ({ serial: offset + line + 1, worker: rows[line] || null })),
      workerCount: rows.length,
      totalHours: rows.reduce((sum, worker) => sum + worker.totalHours, 0),
      totalWages: Math.round(rows.reduce((sum, worker) => sum + worker.totalWages, 0) * 100) / 100
    };
  });
}

export function formDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error('تاريخ التقرير غير صالح.');
  return `${Number(match[3])}/${Number(match[2])}`;
}

export function weeklyFormTitle(report: PayrollReport) {
  const name = (report.site?.name || 'الموقع').replace(/^مشروع\s+/, '');
  const carpentersOnly = report.rows.length > 0 && report.rows.every(row => row.trade.replace(/[ً-ٰٟـ]/g, '') === 'نجار');
  const workers = carpentersOnly ? 'النجارين' : 'العاملين';
  return `اجور العمال ${workers} في مشروع ${name} للفترة من ${formDate(report.start)} الى ${formDate(report.end)}`;
}

const days = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 3 });
export function formDays(value: number) { return days.format(value); }
