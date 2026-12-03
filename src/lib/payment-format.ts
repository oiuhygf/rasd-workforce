import type { PaymentBalanceRow, PaymentMethod } from '../types';
export const paymentMethods: Record<PaymentMethod, string> = { cash: 'نقداً', bank: 'تحويل مصرفي', wallet: 'محفظة إلكترونية' };
export const paymentBalanceLabels: Record<PaymentBalanceRow['status'], string> = { unpaid: 'لم يُصرف', partial: 'صرف جزئي', paid: 'مكتمل الصرف', excess: 'فرق يحتاج مراجعة' };
export const paymentBalanceVariants = { unpaid: 'neutral', partial: 'warning', paid: 'success', excess: 'danger' } as const;
