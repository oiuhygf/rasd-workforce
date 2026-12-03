export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...options.headers } });
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new ApiError('تعذّر الاتصال بخادم الـ API. تأكد من تشغيل الخادم وربطه بالموقع.', response.status || 502);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error || 'تعذّر تنفيذ الطلب. يرجى المحاولة مجدداً.', response.status, data.code);
  return data as T;
}
export const errorMessage = (error: unknown) => {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return 'تعذّر الاتصال بالخادم. تحقق من اتصال الإنترنت.';
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return 'انتهت مهلة الاتصال. يرجى إعادة المحاولة عند استقرار الشبكة.';
  if (error instanceof Error && /[؀-ۿ]/.test(error.message)) return error.message;
  return 'تعذّر إتمام العملية. تحقق من صحة البيانات أو الملف، ثم حاول مجدداً.';
};
