import { useEffect, useRef, useState } from 'react';
import { FolderSync, AlertTriangle } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { archiveFolder, fetchArchive, folderPermission, saveArchiveToFolder, supportsArchiveFolder } from '../lib/archive-device';
import type { WeeklyArchiveMeta } from '../types';

export function ArchiveDeviceSync() {
  const { session, online, navigate, toast, refresh } = useApp(); const running = useRef(false); const [status, setStatus] = useState<'idle' | 'saving' | 'permission'>('idle');
  useEffect(() => {
    if (session?.user.role !== 'admin' || !online || !supportsArchiveFolder()) return;
    let cancelled = false;
    const sync = async () => {
      if (running.current || cancelled) return;
      running.current = true;
      try {
        const folder = await archiveFolder(); if (!folder) return;
        if (!await folderPermission(folder)) { if (!cancelled) setStatus('permission'); return; }
        const pending = await api<WeeklyArchiveMeta[]>('/archives?pendingLocal=true');
        if (!pending.length) { if (!cancelled) setStatus('idle'); return; }
        if (!cancelled) setStatus('saving');
        let saved = 0;
        for (const metadata of pending.slice(0, 12)) { if (cancelled) break; const archive = await fetchArchive(metadata.id, session); await saveArchiveToFolder(archive); saved++; }
        if (saved && !cancelled) { toast(`تم نسخ ${saved} تقارير إلى مجلد الأرشيف على جهاز المدير`); await refresh(); }
      } catch { if (!cancelled) setStatus('permission'); }
      finally { running.current = false; if (!cancelled) setStatus(current => current === 'saving' ? 'idle' : current); }
    };
    void sync(); const timer = setInterval(() => void sync(), 60_000); window.addEventListener('rasd-archive-folder', sync); window.addEventListener('focus', sync);
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener('rasd-archive-folder', sync); window.removeEventListener('focus', sync); };
  }, [session?.user.id, session?.user.credentialVersion, session?.instanceId, online, toast, refresh]);
  if (status === 'idle') return null;
  return <button className={`archive-device-banner ${status === 'permission' ? 'needs-permission' : ''}`} onClick={() => navigate('archives')}>{status === 'saving' ? <FolderSync size={16} className="spin-slow" /> : <AlertTriangle size={16} />}<span>{status === 'saving' ? 'جارٍ حفظ الأرشيف الأسبوعي في مجلد جهاز المدير والتحقق من نسخه...' : 'الأرشيف ينتظر إذن المجلد أو اكتمال الاتصال. افتح الأرشيف لمراجعة حالة الحفظ؛ لن تُصفّر سجلات غير محفوظة.'}</span></button>;
}
