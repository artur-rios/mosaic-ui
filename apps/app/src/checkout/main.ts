import { buildConfig } from '../platform/build-config';
import { openCheckoutPage, type PaddleLike } from './checkout-page';

/** Loads Paddle.js from its CDN, once, and answers it. */
function loadPaddle(src: string): Promise<PaddleLike> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => {
      const paddle = (window as { Paddle?: PaddleLike }).Paddle;
      if (paddle === undefined) {
        reject(new Error('Paddle.js did not load.'));
      } else {
        resolve(paddle);
      }
    };
    script.onerror = () => {
      reject(new Error('Paddle.js could not be loaded.'));
    };
    document.head.append(script);
  });
}

const status = document.getElementById('checkout-status');

void openCheckoutPage({
  search: window.location.search,
  serverUrl: buildConfig.serverUrl,
  fetch: (url, init) => window.fetch(url, init),
  loadScript: loadPaddle,
  say: (text) => {
    if (status !== null) {
      status.textContent = text;
    }
  },
});
