import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, LoaderCircle, RefreshCw } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { Brand, Button, ToastStack } from './components/UI';
import Login from './pages/Login';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Attendance = lazy(() => import('./pages/Attendance'));
const Review = lazy(() => import('./pages/Review'));
const Reports = lazy(() => import('./pages/Reports'));
const Workers = lazy(() => import('./pages/Workers'));
const Sites = lazy(() => import('./pages/Sites'));
const Sync = lazy(() => import('./pages/Sync'));
const Settings = lazy(() => import('./pages/Settings'));
const Archives = lazy(() => import('./pages/Archives'));
const Payments = lazy(() => import('./pages/Payments'));
function LoadingScreen({ compact = false }: { compact?: boolean }) { return <div className={compact ? 'page-loading' : 'boot-screen'}>{!compact && <Brand />}<LoaderCircle size={25} className="spin" /><p>{compact ? 'جارٍ تجهيز مساحة العمل...' : 'نجهّز يوم عمل أكثر تنظيماً...'}</p></div>; }
function Workspace() {
  const { data, session, loading, bootError, retryBoot, route } = useApp();
  if (loading) return <><LoadingScreen /><ToastStack /></>;
  if (bootError) return <div className="boot-screen"><Brand /><span className="boot-error-icon"><AlertTriangle size={29} /></span><h2>تعذّر فتح مساحة العمل</h2><p>{bootError}</p><Button variant="secondary" onClick={retryBoot} icon={<RefreshCw size={16} />}>إعادة المحاولة</Button></div>;
  if (!session || !data) return <><Login /><ToastStack /></>;
  const page = session.user.role === 'supervisor' ? 'attendance' : route.page;
  return <><a href="#main-content" className="skip-link">انتقل إلى المحتوى الرئيسي</a><Layout><Suspense fallback={<LoadingScreen compact />}>{page === 'overview' ? <Dashboard /> : page === 'attendance' ? <Attendance /> : page === 'review' ? <Review /> : page === 'reports' ? <Reports /> : page === 'workers' ? <Workers /> : page === 'sites' ? <Sites /> : page === 'settings' ? <Settings /> : page === 'archives' ? <Archives /> : page === 'payments' ? <Payments /> : <Sync />}</Suspense></Layout><ToastStack /></>;
}
class ErrorBoundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('Application rendering error', error, info.componentStack); }
  render() { return this.state.error ? <div className="boot-screen"><Brand /><AlertTriangle size={32} /><h2>حدث خطأ غير متوقع في الواجهة</h2><p>كشوفك المحفوظة على هذا الجهاز لم تُحذف. أعد تحميل التطبيق للمتابعة.</p><Button onClick={() => location.reload()} icon={<RefreshCw size={16} />}>إعادة تحميل التطبيق</Button></div> : this.props.children; }
}
export default function App() { return <ErrorBoundary><AppProvider><Workspace /></AppProvider></ErrorBoundary>; }
