import type { Worker } from '../types';

export const number = (value: number, decimals = 0) => new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
export const money = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
export function isoDate(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function shiftDate(value: string, days: number) { const d = new Date(`${value}T12:00:00`); d.setDate(d.getDate() + days); return isoDate(d); }
export function weekStart(value = isoDate()) { return shiftDate(value, -((new Date(`${value}T12:00:00`).getDay() + 1) % 7)); }
export function dateLabel(value: string, short = false) { return new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { day: 'numeric', month: short ? 'short' : 'long', year: short ? undefined : 'numeric' }).format(new Date(`${value}T12:00:00`)); }
export function fullDate(value: string) { return new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${value}T12:00:00`)); }
export function timeLabel(value: string) { const date = new Date(value.endsWith('Z') || value.includes('+') ? value : `${value.replace(' ', 'T')}Z`); return new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }).format(date); }
export function initials(name: string) { const parts = name.split(' ').filter(Boolean); return parts.slice(0, 2).map(part => part[0]).join(''); }
export function normalizeArabic(value: string) { return value.toLowerCase().replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^\p{L}\p{N}]/gu, ''); }
export function searchWorkers(workers: Worker[], query: string, excluded = new Set<string>(), limit = 10) {
  const needle = normalizeArabic(query);
  return workers.filter(worker => worker.active && !excluded.has(worker.id)).map(worker => {
    const name = normalizeArabic(worker.name); const code = normalizeArabic(worker.code); const trade = normalizeArabic(worker.trade);
    if (!needle) return { worker, score: 1 };
    if (code === needle || name === needle) return { worker, score: 100 };
    if (name.startsWith(needle) || code.startsWith(needle)) return { worker, score: 80 };
    if (name.includes(needle) || code.includes(needle)) return { worker, score: 60 };
    if (trade.includes(needle)) return { worker, score: 40 };
    let i = 0; for (const char of name) if (char === needle[i]) i++;
    return { worker, score: i === needle.length ? 20 - name.length / 100 : 0 };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.worker.name.localeCompare(b.worker.name, 'ar')).slice(0, limit).map(item => item.worker);
}
export const statusLabels = { approved: 'معتمد', pending: 'بانتظار المراجعة', rejected: 'أُعيد للتعديل' };
export const pageTitles = { overview: 'نظرة عامة', attendance: 'تسجيل الحضور', review: 'مراجعة السجلات', reports: 'التقارير الأسبوعية', payments: 'سجل صرف الرواتب', workers: 'دليل العمال', sites: 'المواقع والمشاريع', sync: 'مركز المزامنة', settings: 'الإعدادات والصلاحيات', archives: 'أرشيف التقارير' };
export function percentChange(current: number, previous: number) { return previous ? Math.round(((current - previous) / previous) * 100) : 0; }
