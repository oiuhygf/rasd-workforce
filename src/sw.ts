/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { syncQueuedTransactions } from './lib/offline';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };
// Apply updates after existing tabs close, without interrupting field drafts.
clientsClaim();
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));
self.addEventListener('sync', ((event: Event & { tag: string; waitUntil(promise: Promise<unknown>): void }) => {
  if (event.tag === 'rasd-attendance-sync') {
    event.waitUntil(syncQueuedTransactions().then(result => {
      if (result.offline) throw new Error('Sync will resume when the network is reachable.');
      return self.clients.matchAll().then(clients => clients.forEach(client => client.postMessage({ type: 'SYNC_FINISHED', ...result })));
    }));
  }
}) as EventListener);
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
