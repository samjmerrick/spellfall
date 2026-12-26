/// <reference lib="webworker" />
// The service worker: keeps the game's own built files for playing offline, and nothing else. It only ever answers for
// the files in its list, so other games, /api and /auth on the same host always go to the network, even when the game
// is served from the root. (Pages have no addresses of their own, so there is no fallback page.)
import { clientsClaim } from 'workbox-core';
import { addPlugins, cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope;

// A host may send its sign-in or "back soon" page instead of a file. Kept, it would be the game's first page from then
// on. Failing here leaves the last good version in place, and the browser tries again later. The one redirect that is
// fine is a host's own from index.html to the folder.
addPlugins([
  {
    fetchDidSucceed: async ({ request, response }) => {
      const asked = new URL(request.url);
      const got = new URL(response.url);
      const folder = asked.pathname.replace(/index\.html$/, '');
      if (response.redirected && (got.origin !== asked.origin || got.pathname !== folder))
        throw new Error(`${asked.pathname} was redirected to ${got.pathname}`);
      return response;
    },
  },
]);

void self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
// The game reads options such as ?seed=7 itself: the page is the same with any.
precacheAndRoute(self.__WB_MANIFEST, { ignoreURLParametersMatching: [/.*/], cleanURLs: false });
