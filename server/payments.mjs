import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { dateSchema, isoDate, roundMoney, shiftDate } from './domain.mjs';
import { readLedger, periodForDate, archivePolicy } from './ledger.mjs';
import { digest, fail, readSetting } from './security.mjs';

const amountSchema = z.number().positive('مبلغ الصرف يجب أن يكون أكبر من صفر').max(1_000_000_000_000).refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.001, 'المبلغ يقبل منزلتين عشريتين كحد أقصى');
export const paymentSchema = z.object({
  transactionId: z.uuid(), siteId: z.string().min(1).max(100), start: dateSchema, end: dateSchema,
  paymentDate: dateSchema, method: z.enum(['cash', 'bank', 'wallet']), reference: z.string().trim().max(150).default(''), note: z.string().trim().max(1000).default(''),
  items: z.array(z.object({ workerId: z.string().min(1).max(100), amount: amountSchema }).strict()).min(1, 'اختر عاملاً واحداً على الأقل').max(1000)
}).strict().refine(value => new Set(value.items.map(item => item.workerId)).size === value.items.length, 'لا يمكن تكرار العامل في قيد الصرف');
const minor = value => Math.round(value * 100);
const units = value => value / 100;
function validatePeriod(start, end) { if (start > end || (new Date(end) - new Date(start)) / 86400000 > 366) throw fail(422, 'اختر فترة استحقاق صحيحة لا تتجاوز سنة واحدة.'); }

function balancePlan(db, siteId, start, end) {
  validatePeriod(start, end);
  const site = db.prepare('SELECT id,name,code,location FROM sites WHERE id=?').get(siteId); if (!site) throw fail(404, 'اختر موقعاً صحيحاً.');
  const logs = readLedger(db, start, end, { siteId });
  const paidRows = db.prepare("SELECT a.log_id,a.worker_id,SUM(a.amount_minor) AS paid FROM payroll_payment_allocations a JOIN payroll_payments p ON p.id=a.payment_id WHERE p.status='recorded' AND a.site_id=? AND a.work_date BETWEEN ? AND ? GROUP BY a.log_id,a.worker_id").all(siteId, start, end);
  const paid = new Map(paidRows.map(row => [`${row.log_id}:${row.worker_id}`, row.paid]));
  const grouped = new Map();
  for (const log of logs.filter(log => log.status === 'approved').sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    for (const entry of log.entries) {
      const worker = grouped.get(entry.workerId) || { workerId: entry.workerId, name: entry.workerName, code: entry.workerCode, trades: new Set(), totalHours: 0, rawWages: 0, lines: [] };
      worker.totalHours += entry.hours; worker.rawWages += entry.hours * entry.wageSnapshot / 8; worker.trades.add(entry.tradeSnapshot);
      worker.lines.push({ logId: log.id, revision: log.revision, workDate: log.date, rawMinor: entry.hours * entry.wageSnapshot / 8 * 100, paidMinor: paid.get(`${log.id}:${entry.workerId}`) || 0 });
      grouped.set(entry.workerId, worker);
    }
  }
  const workers = [...grouped.values()].map(worker => {
    const earnedMinor = minor(roundMoney(worker.rawWages));
    const lines = worker.lines.map((line, index) => ({ ...line, index, earnedMinor: Math.floor(line.rawMinor) }));
    let rounding = earnedMinor - lines.reduce((sum, line) => sum + line.earnedMinor, 0);
    for (const line of [...lines].sort((a, b) => (b.rawMinor - Math.floor(b.rawMinor)) - (a.rawMinor - Math.floor(a.rawMinor)) || a.index - b.index)) { if (rounding <= 0) break; line.earnedMinor++; rounding--; }
    const paidMinor = lines.reduce((sum, line) => sum + line.paidMinor, 0);
    return { ...worker, trade: [...worker.trades].join(' / '), lines, earnedMinor, paidMinor, balanceMinor: Math.max(0, earnedMinor - paidMinor), excessMinor: Math.max(0, paidMinor - earnedMinor) };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return { site, workers, pendingCount: logs.filter(log => log.status === 'pending').length };
}

export function payrollBalances(db, siteId, start, end) {
  const plan = balancePlan(db, siteId, start, end);
  const rows = plan.workers.map(worker => ({ workerId: worker.workerId, name: worker.name, code: worker.code, trade: worker.trade, totalHours: worker.totalHours, workingDays: worker.totalHours / 8, earned: units(worker.earnedMinor), paid: units(worker.paidMinor), balance: units(worker.balanceMinor), excess: units(worker.excessMinor), status: worker.excessMinor ? 'excess' : worker.balanceMinor === 0 ? 'paid' : worker.paidMinor > 0 ? 'partial' : 'unpaid' }));
  return { site: plan.site, start, end, rows, workerCount: rows.length, pendingCount: plan.pendingCount,
    earned: units(plan.workers.reduce((sum, worker) => sum + worker.earnedMinor, 0)), paid: units(plan.workers.reduce((sum, worker) => sum + worker.paidMinor, 0)), balance: units(plan.workers.reduce((sum, worker) => sum + worker.balanceMinor, 0)), excess: units(plan.workers.reduce((sum, worker) => sum + worker.excessMinor, 0)), generatedAt: new Date().toISOString() };
}
export function paymentRecord(db, id) {
  const row = db.prepare('SELECT * FROM payroll_payments WHERE id=?').get(id); if (!row) throw fail(404, 'قيد الصرف غير موجود.');
  const items = db.prepare('SELECT * FROM payroll_payment_items WHERE payment_id=? ORDER BY rowid').all(id).map(item => ({ id: item.id, workerId: item.worker_id, workerName: item.worker_name, workerCode: item.worker_code, trade: item.trade, earned: units(item.earned_minor), paidBefore: units(item.prior_paid_minor), amount: units(item.amount_minor), remainingAfter: units(item.remaining_after_minor) }));
  return { id: row.id, receiptNumber: row.receipt_number, transactionId: row.transaction_id, siteId: row.site_id, siteName: row.site_name, siteCode: row.site_code, start: row.period_start, end: row.period_end, paymentDate: row.payment_date, method: row.method, reference: row.reference, note: row.note, amount: units(row.amount_minor), status: row.status,
    companyName: row.company_name, companyLogo: row.company_logo, issuedBy: row.issued_by, issuedByName: row.issued_by_name, createdAt: row.created_at, voidedAt: row.voided_at, voidedByName: row.voided_by_name, voidReason: row.void_reason, items };
}
export function createPayment(db, payload, actor, audit) {
  if (actor.role !== 'admin') throw fail(403, 'تسجيل صرف الرواتب مخصص لمسؤول الرواتب فقط.');
  const input = paymentSchema.parse(payload); validatePeriod(input.start, input.end);
  if (input.paymentDate > isoDate()) throw fail(422, 'لا يمكن تسجيل صرف بتاريخ مستقبلي.');
  const canonical = { ...input, items: [...input.items].sort((a, b) => a.workerId.localeCompare(b.workerId)) };
  const fingerprint = digest(JSON.stringify(canonical));
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare('SELECT id,fingerprint,issued_by FROM payroll_payments WHERE transaction_id=?').get(input.transactionId);
    if (previous) {
      if (previous.issued_by !== actor.id || previous.fingerprint !== fingerprint) throw fail(409, 'معرّف الصرف مستخدم لمحتوى آخر. حدّث السجل قبل إعادة المحاولة.', 'PAYMENT_IDEMPOTENCY_CONFLICT');
      db.exec('COMMIT'); return { ...paymentRecord(db, previous.id), deduplicated: true };
    }
    const plan = balancePlan(db, input.siteId, input.start, input.end);
    const selected = input.items.map(item => {
      const worker = plan.workers.find(worker => worker.workerId === item.workerId); const amountMinor = minor(item.amount);
      if (!worker || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw fail(422, 'العامل أو مبلغ الصرف غير صالح.');
      if (amountMinor > worker.balanceMinor) throw fail(409, `المبلغ يتجاوز المتبقي للعامل ${worker.name}. ربما سُجل صرف من نافذة أخرى؛ حدّث المستحقات.`, 'PAYMENT_BALANCE_CHANGED');
      return { worker, amountMinor };
    });
    const total = selected.reduce((sum, item) => sum + item.amountMinor, 0); if (!Number.isSafeInteger(total)) throw fail(422, 'المبلغ الإجمالي يتجاوز الحد الرقمي المسموح.');
    const id = randomUUID(); const timestamp = new Date().toISOString();
    const inserted = db.prepare("INSERT INTO payroll_payments(id,transaction_id,fingerprint,site_id,site_name,site_code,period_start,period_end,payment_date,method,reference,note,amount_minor,status,company_name,company_logo,issued_by,issued_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'recorded',?,?,?,?,?)").run(id, input.transactionId, fingerprint, plan.site.id, plan.site.name, plan.site.code, input.start, input.end, input.paymentDate, input.method, input.reference, input.note, total, readSetting(db, 'companyName', 'رَصد'), readSetting(db, 'companyLogo'), actor.id, actor.name, timestamp);
    const receiptNumber = `PAY-${input.paymentDate.slice(0, 4)}-${String(inserted.lastInsertRowid).padStart(6, '0')}`;
    db.prepare('UPDATE payroll_payments SET receipt_number=? WHERE id=?').run(receiptNumber, id);
    const itemInsert = db.prepare('INSERT INTO payroll_payment_items(id,payment_id,worker_id,worker_name,worker_code,trade,earned_minor,prior_paid_minor,amount_minor,remaining_after_minor) VALUES(?,?,?,?,?,?,?,?,?,?)');
    const allocate = db.prepare('INSERT INTO payroll_payment_allocations(payment_id,item_id,log_id,worker_id,site_id,work_date,source_revision,earned_minor,amount_minor) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const { worker, amountMinor } of selected) {
      const itemId = randomUUID(); itemInsert.run(itemId, id, worker.workerId, worker.name, worker.code, worker.trade, worker.earnedMinor, worker.paidMinor, amountMinor, worker.balanceMinor - amountMinor);
      let remaining = amountMinor;
      for (const line of worker.lines) {
        if (!remaining) break;
        const value = Math.min(remaining, Math.max(0, line.earnedMinor - line.paidMinor)); if (!value) continue;
        allocate.run(id, itemId, line.logId, worker.workerId, plan.site.id, line.workDate, line.revision, line.earnedMinor, value); remaining -= value;
      }
      if (remaining) throw fail(409, 'تغيّرت بنود الاستحقاق. أعد تحميل الرصيد قبل الصرف.', 'PAYMENT_BALANCE_CHANGED');
    }
    audit(actor.id, 'payroll.disburse', id, `تم تسجيل صرف ${units(total)} د.ع لعدد ${selected.length} عامل في ${plan.site.name} — ${receiptNumber}`);
    db.exec('COMMIT'); return paymentRecord(db, id);
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}
export function voidPayment(db, id, actor, reason, audit) {
  if (actor.role !== 'admin') throw fail(403, 'إلغاء قيد صرف الرواتب مخصص لمسؤول الرواتب فقط.');
  const record = db.prepare('SELECT * FROM payroll_payments WHERE id=?').get(id); if (!record) throw fail(404, 'قيد الصرف غير موجود.');
  if (record.status === 'voided') return paymentRecord(db, id);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("UPDATE payroll_payments SET status='voided',voided_by=?,voided_by_name=?,voided_at=?,void_reason=? WHERE id=? AND status='recorded'").run(actor.id, actor.name, new Date().toISOString(), reason, id);
    audit(actor.id, 'payroll.void', id, `تم إلغاء قيد ${record.receipt_number} مع الاحتفاظ به للتدقيق. السبب: ${reason}`); db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return paymentRecord(db, id);
}
export function assertUnpaidLog(db, logId) {
  if (db.prepare("SELECT a.id FROM payroll_payment_allocations a JOIN payroll_payments p ON p.id=a.payment_id WHERE a.log_id=? AND p.status='recorded' LIMIT 1").get(logId)) throw fail(409, 'هذا الكشف مرتبط بصرف رواتب مسجل. ألغ قيد الصرف موثقاً أولاً قبل تعديل الكشف أو إرجاعه للمراجعة.', 'PAID_LOG_LOCKED');
}
export function paymentJournal(db, { siteId, start, end, page = 1, limit = 20, query = '' }) {
  validatePeriod(start, end);
  const clauses = ['EXISTS(SELECT 1 FROM payroll_payment_allocations a WHERE a.payment_id=p.id AND a.work_date BETWEEN ? AND ?)']; const params = [start, end];
  if (siteId) { clauses.push('p.site_id=?'); params.push(siteId); }
  if (query) { clauses.push('(p.receipt_number LIKE ? OR p.reference LIKE ? OR EXISTS(SELECT 1 FROM payroll_payment_items i WHERE i.payment_id=p.id AND (i.worker_name LIKE ? OR i.worker_code LIKE ?)))'); params.push(...Array(4).fill(`%${query}%`)); }
  const where = clauses.join(' AND ');
  const summary = db.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN status='recorded' THEN amount_minor ELSE 0 END),0) AS paid,COALESCE(SUM(CASE WHEN status='voided' THEN amount_minor ELSE 0 END),0) AS voided FROM payroll_payments p WHERE ${where}`).get(...params);
  const rows = db.prepare(`SELECT p.id FROM payroll_payments p WHERE ${where} ORDER BY p.created_at DESC,p.sequence DESC LIMIT ? OFFSET ?`).all(...params, limit, (page - 1) * limit).map(row => paymentRecord(db, row.id));
  return { rows, total: summary.total, totalPaid: units(summary.paid), totalVoided: units(summary.voided), page, limit };
}

export function installPaymentRoutes(app, db, { adminOnly, requirePassword, audit }) {
  app.get('/api/payroll/balances', adminOnly, (req, res) => res.json(payrollBalances(db, z.string().min(1).parse(req.query.siteId), dateSchema.parse(req.query.start), dateSchema.parse(req.query.end))));
  app.get('/api/payroll/payments', adminOnly, (req, res) => {
    const input = z.object({ siteId: z.string().optional(), start: dateSchema, end: dateSchema, page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(500).default(20), query: z.string().max(150).default('') }).parse(req.query);
    res.json(paymentJournal(db, input));
  });
  app.post('/api/payroll/payments', adminOnly, (req, res) => {
    const { confirmationPassword, ...payload } = req.body || {}; requirePassword(req, confirmationPassword);
    const result = createPayment(db, payload, req.user, audit); res.status(result.deduplicated ? 200 : 201).json(result);
  });
  app.get('/api/payroll/transactions/:transactionId', adminOnly, (req, res) => {
    const transactionId = z.uuid().parse(req.params.transactionId);
    const row = db.prepare('SELECT id FROM payroll_payments WHERE transaction_id=?').get(transactionId);
    if (!row) throw fail(404, 'لم يُسجّل هذا الطلب في سجل الصرف بعد.', 'PAYMENT_NOT_FOUND');
    res.json(paymentRecord(db, row.id));
  });
  app.get('/api/payroll/payments/:id', adminOnly, (req, res) => res.json(paymentRecord(db, req.params.id)));
  app.post('/api/payroll/payments/:id/void', adminOnly, (req, res) => {
    const input = z.object({ confirmationPassword: z.string().min(1).max(256), reason: z.string().trim().min(5, 'وضّح سبب الإلغاء بخمسة أحرف على الأقل').max(1000), moneyReturnedOrRecordMistaken: z.literal(true) }).strict().parse(req.body);
    requirePassword(req, input.confirmationPassword); res.json(voidPayment(db, req.params.id, req.user, input.reason, audit));
  });
}

export function seedDemoPayments(db) {
  if (db.prepare('SELECT COUNT(*) AS count FROM payroll_payments').get().count) return;
  const policy = archivePolicy(db); const period = periodForDate(shiftDate(isoDate(), -7), policy.weekEndDay);
  const actor = db.prepare("SELECT * FROM users WHERE role='admin' AND active=1 LIMIT 1").get(); if (!actor) return;
  const site = db.prepare('SELECT id FROM sites ORDER BY rowid LIMIT 1').get(); if (!site) return;
  const balances = payrollBalances(db, site.id, period.start, period.end); if (balances.rows.length < 2) return;
  const audit = (userId, action, targetId, detail) => db.prepare('INSERT INTO audit_events(user_id,action,target_id,detail) VALUES(?,?,?,?)').run(userId, action, targetId, detail);
  const selected = balances.rows.slice(0, 2);
  for (const [index, row] of selected.entries()) createPayment(db, { transactionId: randomUUID(), siteId: site.id, start: period.start, end: period.end, paymentDate: isoDate(), method: 'cash', reference: 'قيد تجريبي', note: 'بيانات اصطناعية للاختبار؛ لا تمثل صرفاً مالياً حقيقياً.', items: [{ workerId: row.workerId, amount: index === 0 ? row.balance : Math.max(0.01, Math.floor(row.balance * 50) / 100) }] }, { ...actor, name: 'مسؤول رواتب تجريبي' }, audit);
}
