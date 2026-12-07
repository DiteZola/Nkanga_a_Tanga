/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-99daac06'], (function (workbox) { 'use strict';

  self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
      self.skipWaiting();
    }
  });

  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "aaac3643b1ff5231054c1b5290477d6d"
  }, {
    "url": "pwa-512x512.png",
    "revision": "ae15ce85648c4a23d89407295f20146a"
  }, {
    "url": "pwa-192x192.png",
    "revision": "5dda38ce7a4c7347cf5d36b31f68c6bf"
  }, {
    "url": "index.html",
    "revision": "9a1a75f9f3fb95cb612404e64f3b6ddf"
  }, {
    "url": "icon.svg",
    "revision": "daa2d8c922477f8f9d9fef0e9a0b3fef"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "0bb17ab70ef79ce01488f4042dbfcedd"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/purify.es-B_dfWLHp.js",
    "revision": null
  }, {
    "url": "assets/nkanga_family_emblem_1796459159872-BRhcY-RX.jpg",
    "revision": null
  }, {
    "url": "assets/index.es-4YP9_-Az.js",
    "revision": null
  }, {
    "url": "assets/index-DJDpkUfY.js",
    "revision": null
  }, {
    "url": "assets/index-C5LE0rXS.css",
    "revision": null
  }, {
    "url": "assets/html2canvas-8LzY1PQR.js",
    "revision": null
  }, {
    "url": "assets/hero_nkanga_family_1796459162147-D0DoB8wQ.jpg",
    "revision": null
  }, {
    "url": "assets/avatar_patriarch_1796459161751-Cda0z6Oe.jpg",
    "revision": null
  }, {
    "url": "assets/avatar_matriarch_1796459162979-CWb6I3bG.jpg",
    "revision": null
  }, {
    "url": "assets/aldeia_tanga_vista_1796459161390-DAnfZb3U.jpg",
    "revision": null
  }, {
    "url": "assets/aistudio/file_00000000d7c08210979eef43a2be7e59_1f85f6da.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "0bb17ab70ef79ce01488f4042dbfcedd"
  }, {
    "url": "icon.svg",
    "revision": "daa2d8c922477f8f9d9fef0e9a0b3fef"
  }, {
    "url": "pwa-192x192.png",
    "revision": "5dda38ce7a4c7347cf5d36b31f68c6bf"
  }, {
    "url": "pwa-512x512.png",
    "revision": "ae15ce85648c4a23d89407295f20146a"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "aaac3643b1ff5231054c1b5290477d6d"
  }, {
    "url": "manifest.webmanifest",
    "revision": "2b6c4740df0c3594a0e6225c883a2c3a"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api\//]
  }));
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.StaleWhileRevalidate({
    "cacheName": "google-fonts-stylesheets",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-webfonts",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 30,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
