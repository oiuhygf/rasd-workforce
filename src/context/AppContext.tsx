import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, errorMessage } from '../lib/api';
import { cacheBootstrap, cachedBootstrap, cachedSession, clearSession, database, getQueue, lastSyncTime, persistSession, syncQueuedTransactions } from '../lib/offline';
import { activateOfflineAccess, clearOfflineAccess, forgetUnlockedKey, unlockOffline } from '../lib/auth-cache';
import { shiftDate } from '../lib/format';
import type { AuthConfig, Bootstrap, QueuedTransaction, Role, Route, Session, ToastMessage, User } from '../types';

interface AppContextValue {
  data: Bootstrap | null; session: Session | null; loading: boolean; bootError: string; online: boolean;
  syncing: boolean; queue: QueuedTransaction[]; lastSync?: string; route: Route; authExpired: boolean;
  authConfig: AuthConfig | null; loginRole: Role; lockedUser: User | null;
  navigate: (page: Route['page'], options?: Omit<Route, 'page'>) => void;
  refresh: () => Promise<void>; refreshQueue: () => Promise<void>; syncNow: (manual?: boolean) => Promise<void>;
  switchRole: (role: Role) => Promise<void>; login: (username: string, password: string) => Promise<void>; logout: () => Promise<void>;
  lock: () => void; setLoginRole: (role: Role) => void; loadAuthConfig: () => Promise<void>;
  setupAdmin: (input: { setupCode: string; name: string; username: string; password: string }) => Promise<void>;
  toast: (title: string, type?: ToastMessage['type'], description?: string) => void;
  toasts: ToastMessage[]; dismissToast: (id: string) => void; retryBoot: () => void;
}
const AppContext = createContext<AppContextValue | null>(null);
function routeFromLocation(): Route {
  const path = location.pathname.split('/')[1] || 'overview';
  const pages = ['overview', 'attendance', 'review', 'reports', 'payments', 'workers', 'sites', 'sync', 'settings', 'archives'];
  const params = new URLSearchParams(location.search);
  return { page: (pages.includes(path) ? path : 'overview') as Route['page'], siteId: params.get('site') || undefined, date: params.get('date') || undefined, workerId: params.get('worker') || undefined, archiveId: params.get('archive') || undefined, start: params.get('start') || undefined, end: params.get('end') || undefined, paymentId: params.get('payment') || undefined };
}
function localToday() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function AppProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Bootstrap | null>(null); const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true); const [bootError, setBootError] = useState(''); const [online, setOnline] = useState(navigator.onLine);
  const [syncing, setSyncing] = useState(false); const [queue, setQueue] = useState<QueuedTransaction[]>([]); const [lastSync, setLastSync] = useState<string>();
  const [route, setRoute] = useState<Route>(routeFromLocation); const [authExpired, setAuthExpired] = useState(false);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null); const [loginRole, setLoginRole] = useState<Role>('admin'); const [lockedUser, setLockedUser] = useState<User | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]); const sessionRef = useRef<Session | null>(null); const syncRef = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const dismissToast = useCallback((id: string) => setToasts(items => items.filter(item => item.id !== id)), []);
  const toast = useCallback((title: string, type: ToastMessage['type'] = 'success', description?: string) => { const id = crypto.randomUUID(); setToasts(items => [...items.slice(-3), { id, title, type, description }]); timers.current.push(setTimeout(() => dismissToast(id), type === 'error' ? 8000 : 5000)); }, [dismissToast]);
  const navigate = useCallback((page: Route['page'], options: Omit<Route, 'page'> = {}) => {
    const allowed = sessionRef.current?.user.role === 'supervisor' ? 'attendance' : page;
    const params = new URLSearchParams(); if (options.siteId) params.set('site', options.siteId); if (options.date) params.set('date', options.date); if (options.workerId) params.set('worker', options.workerId); if (options.archiveId) params.set('archive', options.archiveId); if (options.start) params.set('start', options.start); if (options.end) params.set('end', options.end); if (options.paymentId) params.set('payment', options.paymentId);
    const next = { page: allowed, ...options }; history.pushState(next, '', `/${allowed === 'overview' ? '' : allowed}${params.size ? `?${params}` : ''}`); setRoute(next); window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);
  const refreshQueue = useCallback(async () => { const current = sessionRef.current; setQueue(current ? await getQueue(current.user.id) : []); setLastSync(await lastSyncTime()); }, []);
  const loadAuthConfig = useCallback(async () => {
    try { const config = await api<AuthConfig>('/auth/config', { signal: AbortSignal.timeout(8000) }); if (!config || typeof config !== 'object' || !Array.isArray(config.supervisors)) throw new Error('Invalid config'); setAuthConfig(config); await (await database()).put('meta', config, 'authConfig'); setOnline(true); }
    catch { const saved = await (await database()).get('meta', 'authConfig') as AuthConfig | undefined; if (saved && Array.isArray(saved.supervisors)) setAuthConfig(saved); setOnline(false); }
  }, []);
  const lock = useCallback(() => {
    const current = sessionRef.current; if (current) { setLockedUser(current.user); setLoginRole(current.user.role); }
    sessionRef.current = null; forgetUnlockedKey(); setSession(null); setData(null); setQueue([]);
    void loadAuthConfig();
  }, [loadAuthConfig]);
  const expire = useCallback(async () => { lock(); setAuthExpired(true); await clearSession(); await clearOfflineAccess(); }, [lock]);
  const refresh = useCallback(async () => {
    const current = sessionRef.current; if (!current) return;
    try {
      const fresh = await api<Bootstrap>('/bootstrap', { signal: AbortSignal.timeout(12_000) });
      if (fresh.user.id !== sessionRef.current?.user.id || fresh.user.credentialVersion !== sessionRef.current.user.credentialVersion) return;
      const updated: Session = { user: fresh.user, expiresAt: fresh.expiresAt, demoMode: fresh.demoMode, instanceId: fresh.instanceId };
      sessionRef.current = updated; setSession(updated); setLockedUser(fresh.user); setData(fresh); setOnline(true); setAuthExpired(false); await cacheBootstrap(fresh); await persistSession(updated, false);
    } catch (error) { if (error instanceof ApiError && error.status === 401) await expire(); else if (!(error instanceof ApiError)) setOnline(false); }
    await refreshQueue();
  }, [expire, refreshQueue]);
  const syncNow = useCallback(async (manual = false) => {
    const current = sessionRef.current; if (!current || syncRef.current) return;
    if (!navigator.onLine) { setOnline(false); if (manual) toast('لا يوجد اتصال بالإنترنت', 'info', 'جميع الكشوف محفوظة محلياً.'); return; }
    syncRef.current = true; setSyncing(true); const started = Date.now();
    try {
      await api('/health', { signal: AbortSignal.timeout(8000) }); setOnline(true);
      const result = await syncQueuedTransactions(current.user.id);
      if (current.user.id !== sessionRef.current?.user.id) return;
      if (result.busy) { if (manual) toast('المزامنة جارية في الخلفية', 'info'); return; }
      if (result.authRequired) { await expire(); toast('أعد الدخول لإكمال المزامنة', 'info', 'الكشوف غير المتزامنة لم تُحذف.'); }
      else if (result.offline) { setOnline(false); if (manual) toast('الخادم غير متاح حالياً', 'info', 'كشوفك محفوظة، وستُعاد المحاولة تلقائياً.'); }
      else { await refresh(); if (result.conflicts) toast('توجد سجلات تحتاج إلى مراجعة', 'error'); else if (manual || result.synced) toast(result.synced ? `تمت مزامنة ${result.synced} كشف بنجاح` : 'جميع بياناتك محدّثة'); }
    } catch { setOnline(false); if (manual) toast('تعذّر الاتصال بالخادم', 'info', 'يمكنك متابعة تسجيل الحضور دون اتصال بعد فتح الحساب.'); }
    finally { await refreshQueue(); await new Promise(resolve => setTimeout(resolve, Math.max(0, 400 - (Date.now() - started)))); syncRef.current = false; setSyncing(false); }
  }, [expire, refresh, refreshQueue, toast]);
  const acceptSession = useCallback(async (next: Session, secret: string) => {
    await activateOfflineAccess(next, secret); await persistSession(next); sessionRef.current = next;
    let fresh: Bootstrap | undefined;
    try { fresh = await api<Bootstrap>('/bootstrap'); await cacheBootstrap(fresh); setOnline(true); }
    catch (error) { fresh = await cachedBootstrap(next.user.id); if (!fresh) { sessionRef.current = null; throw error; } setOnline(false); }
    setSession(next); setLockedUser(next.user); setData(fresh); setAuthExpired(false); setQueue(await getQueue(next.user.id)); setLastSync(await lastSyncTime());
    localStorage.removeItem('rasd-logged-out');
    if (next.user.role === 'supervisor') { const { page: _page, ...options } = routeFromLocation(); navigate('attendance', options); }
  }, [navigate]);
  const login = useCallback(async (username: string, password: string) => {
    try {
      const next = await api<Session>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(12_000) });
      await acceptSession(next, password); toast('تم تسجيل الدخول بأمان');
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const profile = await unlockOffline(username, password); const saved = await cachedSession();
      if (!saved || saved.user.id !== profile.user.id) throw new Error('انتهت صلاحية الدخول المحلي. اتصل بالإنترنت لتجديد الحساب.');
      const snapshot = await cachedBootstrap(saved.user.id); if (!snapshot) throw new Error('لا توجد نسخة محفوظة صالحة لهذا الحساب. اتصل بالإنترنت مرة واحدة.');
      const today = localToday(); const startDay = new Date(`${snapshot.weekStart}T12:00:00`).getDay(); const todayDay = new Date(`${today}T12:00:00`).getDay(); const offlineData = { ...snapshot, today, weekStart: shiftDate(today, -((todayDay - startDay + 7) % 7)) };
      sessionRef.current = saved; setSession(saved); setLockedUser(saved.user); setData(offlineData); setOnline(false); setAuthExpired(false); setQueue(await getQueue(saved.user.id));
      if (saved.user.role === 'supervisor') { const { page: _page, ...options } = routeFromLocation(); navigate('attendance', options); } toast('تم فتح الحساب دون اتصال', 'info', 'يمكنك تسجيل الحضور وحفظه على هذا الجهاز.');
    }
  }, [acceptSession, navigate, toast]);
  const setupAdmin = useCallback(async (input: { setupCode: string; name: string; username: string; password: string }) => {
    const next = await api<Session>('/auth/setup', { method: 'POST', body: JSON.stringify(input) }); await acceptSession(next, input.password); await loadAuthConfig(); navigate('settings'); toast('تم تأمين حساب المدير', 'success', 'عيّن الآن رمزاً من ٤ أرقام لكل مشرف من تبويب المشرفين.');
  }, [acceptSession, loadAuthConfig, navigate, toast]);
  const boot = useCallback(async () => {
    setLoading(true); setBootError(''); forgetUnlockedKey(); sessionRef.current = null; setSession(null); setData(null);
    try { await loadAuthConfig(); const saved = await cachedSession(); if (saved) { setLockedUser(saved.user); setLoginRole(saved.user.role); } }
    catch (error) { setBootError(errorMessage(error)); }
    finally { setLoading(false); }
  }, [loadAuthConfig]);
  useEffect(() => { void boot(); return () => timers.current.forEach(clearTimeout); }, [boot]);
  useEffect(() => {
    const pop = () => setRoute(sessionRef.current?.user.role === 'supervisor' ? { page: 'attendance' } : routeFromLocation());
    const offline = () => { setOnline(false); if (sessionRef.current) toast('وضع عدم الاتصال مفعّل', 'info', 'ستُحفظ الكشوف على هذا الجهاز.'); };
    const onlineHandler = () => { void loadAuthConfig(); if (sessionRef.current) void syncNow(); };
    const message = (event: MessageEvent) => { if (['QUEUE_CHANGED', 'SYNC_FINISHED'].includes(event.data?.type)) void refreshQueue(); if (event.data?.type === 'SYNC_FINISHED' && event.data.synced && sessionRef.current) void refresh(); };
    window.addEventListener('popstate', pop); window.addEventListener('offline', offline); window.addEventListener('online', onlineHandler);
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('rasd-sync') : null; channel?.addEventListener('message', message); navigator.serviceWorker?.addEventListener('message', message);
    return () => { window.removeEventListener('popstate', pop); window.removeEventListener('offline', offline); window.removeEventListener('online', onlineHandler); channel?.close(); navigator.serviceWorker?.removeEventListener('message', message); };
  }, [loadAuthConfig, syncNow, refreshQueue, refresh, toast]);
  useEffect(() => { if (session && !authExpired && queue.some(item => item.status === 'queued') && online) void syncNow(); }, [session?.user.id, queue.length, online, authExpired, syncNow]);
  useEffect(() => { if (!session || !queue.some(item => item.status === 'queued') || authExpired) return; const retry = setInterval(() => { if (navigator.onLine) void syncNow(); }, 30_000); return () => clearInterval(retry); }, [session?.user.id, queue.length, authExpired, syncNow]);
  useEffect(() => {
    if (!session) return;
    let lastAction = Date.now(); let hiddenAt = 0;
    const action = () => { lastAction = Date.now(); };
    const visibility = () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 5 * 60_000) lock(); };
    for (const name of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(name, action, { passive: true });
    document.addEventListener('visibilitychange', visibility);
    const idle = setInterval(() => { if (Date.now() - lastAction > (data?.idleLockMinutes || 15) * 60_000) lock(); }, 15_000);
    return () => { for (const name of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(name, action); document.removeEventListener('visibilitychange', visibility); clearInterval(idle); };
  }, [session?.user.id, data?.idleLockMinutes, lock]);
  const switchRole = useCallback(async (role: Role) => { lock(); setLoginRole(role); navigate(role === 'admin' ? 'overview' : 'attendance'); }, [lock, navigate]);
  const logout = useCallback(async () => {
    const current = sessionRef.current; const pending = current ? await getQueue(current.user.id) : [];
    if (pending.length && !window.confirm('توجد كشوف غير متزامنة. ستبقى لهذا الحساب على الجهاز وتتطلب الدخول بالحساب نفسه لإرسالها. هل تريد الخروج؟')) return;
    sessionRef.current = null; setSession(null); setData(null); setQueue([]); setAuthExpired(false); setLockedUser(null); localStorage.setItem('rasd-logged-out', '1');
    await clearSession(); await clearOfflineAccess();
    try { await api('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(8000) }); } catch {}
    await loadAuthConfig();
  }, [loadAuthConfig]);
  return <AppContext.Provider value={{ data, session, loading, bootError, online, syncing, queue, lastSync, route, authExpired, authConfig, loginRole, lockedUser, setLoginRole, loadAuthConfig, lock, navigate, refresh, refreshQueue, syncNow, switchRole, login, logout, setupAdmin, toast, toasts, dismissToast, retryBoot: () => void boot() }}>{children}</AppContext.Provider>;
}
export function useApp() { const value = useContext(AppContext); if (!value) throw new Error('App provider is required'); return value; }
