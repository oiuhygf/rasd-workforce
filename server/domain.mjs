import { z } from 'zod';
z.config(z.locales.ar());

export function isoDate(value = new Date()) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function shiftDate(value, days) {
  const d = new Date(`${value}T12:00:00`);
  d.setDate(d.getDate() + days);
  return isoDate(d);
}

export function weekStart(value = isoDate()) {
  const d = new Date(`${value}T12:00:00`);
  return shiftDate(value, -((d.getDay() + 1) % 7));
}

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'صيغة التاريخ غير صحيحة').refine(value => {
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'التاريخ غير صالح');

export const hoursSchema = z.number().min(0.25, 'الحد الأدنى ربع ساعة').max(24, 'الحد الأقصى ٢٤ ساعة').multipleOf(0.25, 'يجب إدخال الساعات بمضاعفات ربع ساعة');

export const workerSchema = z.object({
  code: z.string().trim().min(1, 'رقم العامل مطلوب').max(30),
  name: z.string().trim().min(3, 'الاسم الثلاثي مطلوب').max(150),
  trade: z.string().trim().min(2, 'صفة العامل مطلوبة').max(80),
  dailyWage: z.number().int().min(1, 'أجرة اليوم يجب أن تكون أكبر من صفر').max(100_000_000),
  active: z.boolean().default(true)
}).strict();

export const attendanceEntrySchema = z.object({
  workerId: z.string().min(1).max(80), hours: hoursSchema,
  tradeOverride: z.string().trim().min(2).max(80).nullable().optional(),
  dailyWageOverride: z.number().int().min(1).max(100_000_000).nullable().optional()
}).strict();

export const submissionSchema = z.object({
  transactionId: z.uuid(),
  expectedUserId: z.string().min(1).max(80),
  siteId: z.string().min(1).max(80),
  date: dateSchema,
  expectedRevision: z.number().int().nonnegative(),
  entries: z.array(attendanceEntrySchema).min(1, 'أضف عاملاً واحداً على الأقل').max(1000),
  note: z.string().trim().max(1000).default(''),
  recordedAt: z.iso.datetime().optional(),
  expectedInstanceId: z.string().max(100).optional()
}).strict().refine(value => new Set(value.entries.map(entry => entry.workerId)).size === value.entries.length, 'لا يمكن تكرار العامل في الكشف نفسه');

export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function summarizePayroll(rows) {
  const workers = new Map();
  for (const row of rows) {
    const existing = workers.get(row.workerId) ?? { workerId: row.workerId, name: row.name, trade: row.trade, dailyWage: row.dailyWage, totalHours: 0, totalWages: 0, sites: new Set(), rates: new Set(), trades: new Set() };
    existing.totalHours += Number(row.hours);
    existing.totalWages += Number(row.hours) * (Number(row.wageSnapshot ?? row.dailyWage) / 8);
    existing.rates.add(Number(row.wageSnapshot ?? row.dailyWage));
    if (row.trade) existing.trades.add(row.trade);
    if (row.siteName) existing.sites.add(row.siteName);
    workers.set(row.workerId, existing);
  }
  const data = [...workers.values()].map(({ rates, trades, ...row }) => ({ ...row, trade: [...trades].join(' / '), dailyWage: rates.size > 1 ? roundMoney(row.totalWages / row.totalHours * 8) : row.dailyWage, rateVaries: rates.size > 1, workingDays: row.totalHours / 8, totalWages: roundMoney(row.totalWages), sites: [...row.sites] })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return {
    rows: data,
    totalHours: data.reduce((sum, row) => sum + row.totalHours, 0),
    workingDays: data.reduce((sum, row) => sum + row.totalHours, 0) / 8,
    totalWages: roundMoney(data.reduce((sum, row) => sum + row.totalWages, 0)),
    workerCount: data.length
  };
}

export function findAnomalies(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.workerId}:${row.date}`;
    const group = groups.get(key) ?? { workerId: row.workerId, name: row.name, code: row.code, date: row.date, totalHours: 0, sites: [], logIds: [] };
    group.totalHours += Number(row.hours);
    if (!group.sites.includes(row.siteName)) group.sites.push(row.siteName);
    if (!group.logIds.includes(row.logId)) group.logIds.push(row.logId);
    groups.set(key, group);
  }
  return [...groups.values()].filter(row => row.sites.length > 1 && row.totalHours > 12).map(row => ({ ...row, severity: row.totalHours > 16 ? 'critical' : 'warning' })).sort((a, b) => b.date.localeCompare(a.date) || b.totalHours - a.totalHours);
}
