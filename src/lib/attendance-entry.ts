import type { Entry } from '../types';

export function payloadEntries(entries: Entry[]): Entry[] {
  return entries.map(entry => ({ workerId: entry.workerId, hours: entry.hours,
    ...(Object.hasOwn(entry, 'tradeOverride') ? { tradeOverride: entry.tradeOverride || null } : {}),
    ...(Object.hasOwn(entry, 'dailyWageOverride') ? { dailyWageOverride: entry.dailyWageOverride ?? null } : {})
  }));
}
export function draftEntries(entries: Entry[]): Entry[] {
  return entries.map(entry => ({ ...payloadEntries([entry])[0],
    ...(entry.workerName ? { workerName: entry.workerName } : {}),
    ...(entry.workerCode ? { workerCode: entry.workerCode } : {}),
    ...(entry.tradeSnapshot ? { tradeSnapshot: entry.tradeSnapshot } : {})
  }));
}
