import { api, ApiError } from './api';
import { database } from './offline';
import { decryptPrivate, encryptPrivate } from './auth-cache';
import type { Session, WeeklyArchive } from '../types';

type Directory = FileSystemDirectoryHandle & { queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>; requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState> };
interface PickerWindow extends Window { showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle> }
export interface SavedArchiveFile { name: string; sha256: string; bytes: number }
const safeName = (value: string) => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim().slice(0, 100) || 'site';
export async function sha256(value: Uint8Array) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(value)))).map(byte => byte.toString(16).padStart(2, '0')).join(''); }
export async function deviceId() { const db = await database(); let id = await db.get('meta', 'deviceId') as string | undefined; if (!id) { id = crypto.randomUUID(); await db.put('meta', id, 'deviceId'); } return id; }
export function supportsArchiveFolder() { return window.isSecureContext && window.top === window.self && Boolean((window as PickerWindow).showDirectoryPicker); }
export async function archiveFolder() { return (await database()).get('meta', 'archiveDirectory') as Promise<Directory | undefined>; }
export async function chooseArchiveFolder() {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('الحفظ المباشر في مجلد متاح في Chrome وEdge على الحاسوب. استخدم تنزيل ملف الأرشيف في هذا المتصفح.');
  const handle = await picker.call(window, { id: 'rasd-weekly-archives', mode: 'readwrite' }) as Directory;
  await (await database()).put('meta', handle, 'archiveDirectory');
  window.dispatchEvent(new Event('rasd-archive-folder')); return handle;
}
export async function forgetArchiveFolder() { await (await database()).delete('meta', 'archiveDirectory'); window.dispatchEvent(new Event('rasd-archive-folder')); }
export async function folderPermission(handle: Directory, request = false) {
  if (await handle.queryPermission({ mode: 'readwrite' }) === 'granted') return true;
  return request && await handle.requestPermission({ mode: 'readwrite' }) === 'granted';
}
export async function cachedArchives(session: Session) {
  const db = await database(); const keys = await db.getAllKeys('archiveCache'); const archives: WeeklyArchive[] = [];
  for (const id of keys) { const saved = await db.get('archiveCache', id); if (saved?.userId === session.user.id) { const archive = await decryptPrivate<WeeklyArchive>(saved.packet, `archive:${id}`); if (archive) archives.push(archive); } }
  return archives.sort((a, b) => b.end.localeCompare(a.end) || b.createdAt.localeCompare(a.createdAt));
}
export async function fetchArchive(id: string, session: Session) {
  const db = await database();
  try {
    const archive = await api<WeeklyArchive>(`/archives/${id}`);
    await db.put('archiveCache', { userId: session.user.id, packet: await encryptPrivate(archive, session, `archive:${id}`) }, id);
    return archive;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const saved = await db.get('archiveCache', id);
    if (saved?.userId === session.user.id) { const archive = await decryptPrivate<WeeklyArchive>(saved.packet, `archive:${id}`); if (archive) return archive; }
    throw error;
  }
}
async function buildArchiveZip(archive: WeeklyArchive) {
  const { createSitePayrollWorkbook } = await import('./payroll-workbook');
  const zipModule = await import('jszip'); const zip = new zipModule.default();
  const book = await createSitePayrollWorkbook(archive.report); book.modified = new Date(archive.report.generatedAt);
  const xlsx = new Uint8Array(await book.xlsx.writeBuffer());
  const report = new TextEncoder().encode(JSON.stringify({ formatVersion: 1, archive: { id: archive.id, contentHash: archive.contentHash, siteId: archive.siteId, siteName: archive.siteName, start: archive.start, end: archive.end }, report: archive.report, sourceLogs: archive.sourceLogs }, null, 2));
  const files = [
    { name: 'payroll.xlsx', sha256: await sha256(xlsx), bytes: xlsx.length },
    { name: 'report.json', sha256: await sha256(report), bytes: report.length }
  ];
  const date = new Date(archive.createdAt);
  zip.file('payroll.xlsx', xlsx, { date }); zip.file('report.json', report, { date });
  zip.file('MANIFEST.json', JSON.stringify({ application: 'رَصد', version: 1, archiveId: archive.id, contentHash: archive.contentHash, siteName: archive.siteName, period: [archive.start, archive.end], files }, null, 2), { date });
  const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const code = archive.siteCode.replace(/[^A-Za-z0-9_-]/g, '') || 'site';
  return { data, name: `rasd-${code}-${archive.start}-${archive.id.slice(0, 8)}.zip`, sha256: await sha256(data) };
}
export async function downloadArchive(archive: WeeklyArchive) {
  const file = await buildArchiveZip(archive);
  const url = URL.createObjectURL(new Blob([new Uint8Array(file.data)], { type: 'application/zip' }));
  const link = document.createElement('a'); link.href = url; link.download = file.name; link.hidden = true; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  return [{ name: file.name, sha256: file.sha256, bytes: file.data.length }];
}
export async function saveArchiveToFolder(archive: WeeklyArchive, requestPermission = false) {
  const root = await archiveFolder(); if (!root) throw new Error('اختر مجلد الأرشفة على جهاز المدير أولاً.');
  if (!await folderPermission(root, requestPermission)) throw new Error('يلزم تجديد إذن الكتابة في مجلد الأرشيف. اضغط زر اختيار أو تفعيل المجلد.');
  const file = await buildArchiveZip(archive);
  let folder = await root.getDirectoryHandle('Rasd-Weekly-Archives', { create: true });
  folder = await folder.getDirectoryHandle(archive.start.slice(0, 4), { create: true });
  folder = await folder.getDirectoryHandle(`${archive.start}_${archive.end}`, { create: true });
  folder = await folder.getDirectoryHandle(safeName(`${archive.siteCode} - ${archive.siteName}`), { create: true });
  let name = file.name;
  try {
    const prior = await (await folder.getFileHandle(name)).getFile();
    const same = prior.size === file.data.length && await sha256(new Uint8Array(await prior.arrayBuffer())) === file.sha256;
    if (!same) name = name.replace('.zip', `-${file.sha256.slice(0, 8)}.zip`);
  } catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
  const handle = await folder.getFileHandle(name, { create: true });
  const stream = await handle.createWritable(); await stream.write(new Uint8Array(file.data)); await stream.close();
  const verified = new Uint8Array(await (await handle.getFile()).arrayBuffer());
  if (await sha256(verified) !== file.sha256) throw new Error('لم تنجح مطابقة الملف بعد الحفظ. لم يتم تأكيد الأرشيف أو السماح بالتصفير.');
  const files: SavedArchiveFile[] = [{ name, sha256: file.sha256, bytes: verified.length }];
  await api(`/archives/${archive.id}/confirm-local`, { method: 'POST', body: JSON.stringify({ contentHash: archive.contentHash, deviceId: await deviceId(), method: 'filesystem', files }) });
  return files;
}
