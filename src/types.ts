export type Role = 'admin' | 'supervisor';
export type Page = 'overview' | 'attendance' | 'review' | 'reports' | 'payments' | 'workers' | 'sites' | 'sync' | 'settings' | 'archives';
export type LogStatus = 'pending' | 'approved' | 'rejected';
export interface User { id: string; name: string; username: string; role: Role; credentialVersion?: number; allowDailyOverrides?: boolean }
export interface Session { user: User; expiresAt: number; demoMode: boolean; cachedAt?: number; instanceId?: string }
export interface Worker { id: string; code: string; name: string; trade: string; dailyWage?: number; active: boolean }
export interface Site { id: string; code: string; name: string; location: string; supervisorId: string | null; supervisorName: string | null; active: boolean; color: string }
export interface Entry { workerId: string; hours: number; wageSnapshot?: number; workerName?: string; workerCode?: string; tradeSnapshot?: string; baseWageSnapshot?: number; baseTradeSnapshot?: string; tradeOverride?: string | null; dailyWageOverride?: number | null }
export interface DailyLog {
  id: string; siteId: string; date: string; status: LogStatus; revision: number; submittedBy: string;
  submittedByName: string; submittedAt: string; approvedAt: string | null; note: string; siteName: string;
  entries: Entry[]; workerCount: number; totalHours: number; totalWages?: number; archived?: boolean; paymentLocked?: boolean;
}
export interface Anomaly { workerId: string; name: string; code: string; date: string; totalHours: number; sites: string[]; logIds: string[]; severity: 'warning' | 'critical' }
export interface Activity { id: number; action: string; detail: string; createdAt: string; actorName: string }
export interface Supervisor { id: string; name: string; username: string; active?: boolean; pinReady?: boolean; allowDailyOverrides?: boolean; siteIds?: string[]; deletedAt?: string | null }
export interface Bootstrap extends Session {
  today: string; weekStart: string; companyName: string; companyLogo?: string; idleLockMinutes?: number; workers: Worker[]; sites: Site[]; logs: DailyLog[]; deletedSites?: Site[]; archivePolicy?: ArchivePolicy; archivePendingLocal?: number;
  supervisors?: Supervisor[]; anomalies?: Anomaly[]; activity?: Activity[];
}
export interface SubmissionPayload { transactionId: string; expectedUserId: string; siteId: string; date: string; expectedRevision: number; entries: Entry[]; note: string; recordedAt?: string; expectedInstanceId?: string }
export interface QueuedTransaction { id: string; userId: string; payload: SubmissionPayload; createdAt: string; attempts: number; status: 'queued' | 'conflict'; error?: string; errorCode?: string }
export interface Draft { key: string; userId: string; siteId: string; date: string; entries: Entry[]; expectedRevision: number; note: string; updatedAt: string; queuedId?: string; savedStatus?: string; recordedAt?: string; archived?: boolean }
export interface PayrollRow { workerId: string; name: string; trade: string; dailyWage: number; totalHours: number; workingDays: number; totalWages: number; sites: string[]; rateVaries?: boolean }
export interface PayrollReport { rows: PayrollRow[]; totalHours: number; workingDays: number; totalWages: number; workerCount: number; site: Pick<Site, 'id' | 'name' | 'location' | 'code'> | null; start: string; end: string; pendingCount: number; generatedAt: string; companyName: string }
export interface Route { page: Page; siteId?: string; date?: string; workerId?: string; archiveId?: string; start?: string; end?: string; paymentId?: string }
export type PaymentMethod = 'cash' | 'bank' | 'wallet';
export interface PaymentBalanceRow { workerId: string; name: string; code: string; trade: string; totalHours: number; workingDays: number; earned: number; paid: number; balance: number; excess: number; status: 'unpaid' | 'partial' | 'paid' | 'excess' }
export interface PaymentBalances { site: Pick<Site, 'id' | 'name' | 'code' | 'location'>; start: string; end: string; rows: PaymentBalanceRow[]; workerCount: number; pendingCount: number; earned: number; paid: number; balance: number; excess: number; generatedAt: string }
export interface PaymentInput { transactionId: string; siteId: string; start: string; end: string; paymentDate: string; method: PaymentMethod; reference: string; note: string; items: { workerId: string; amount: number }[] }
export interface PaymentItem { id: string; workerId: string; workerName: string; workerCode: string; trade: string; earned: number; paidBefore: number; amount: number; remainingAfter: number }
export interface PayrollPayment { id: string; receiptNumber: string; transactionId: string; siteId: string; siteName: string; siteCode: string; start: string; end: string; paymentDate: string; method: PaymentMethod; reference: string; note: string; amount: number; status: 'recorded' | 'voided'; companyName: string; companyLogo: string; issuedBy: string; issuedByName: string; createdAt: string; voidedAt: string | null; voidedByName: string | null; voidReason: string | null; items: PaymentItem[]; deduplicated?: boolean }
export interface PaymentJournal { rows: PayrollPayment[]; total: number; totalPaid: number; totalVoided: number; page: number; limit: number }
export interface ArchivePolicy { automaticArchive: boolean; automaticPurge: boolean; weekEndDay: number; closeTime: string; retentionDays: number; requireLocalCopy: boolean; configuredBy?: string | null }
export interface AuthConfig { demoMode: boolean; setupRequired: boolean; instanceId: string; companyName: string; companyLogo: string; adminUsername: string; supervisors: Pick<Supervisor, 'id' | 'name' | 'username'>[] }
export interface WeeklyArchiveMeta { id: string; siteId: string; siteName: string; siteCode: string; start: string; end: string; contentHash: string; workerCount: number; totalWages: number; complete: boolean; createdAt: string; localSavedAt: string | null; localDeviceId: string | null; localMethod: string | null; sourceLogCount: number; duplicate?: boolean }
export interface WeeklyArchive extends WeeklyArchiveMeta { report: PayrollReport; sourceLogs: DailyLog[]; formatVersion: number }
export interface CompanySettings { companyName: string; companyLogo: string; idleLockMinutes: number; archivePolicy: ArchivePolicy; lastArchiveRun?: string }
export interface TrashItems { workers: (Worker & { deletedAt: string })[]; sites: (Site & { deletedAt: string })[]; supervisors: (Supervisor & { deletedAt: string })[] }
export interface ToastMessage { id: string; title: string; description?: string; type: 'success' | 'error' | 'info' }
