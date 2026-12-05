import { AbortError, HttpClient, HttpError, HttpResponse, TimeoutError, type HttpRequest } from '@microsoft/signalr';

import type { FetchLike } from './server-client';

/**
 * SignalR's HTTP client over a FetchLike: how the installed apps reach a server's sync hub. Their content security policy
 * admits no connection but Tauri's own, so the hub is reached by long polling through Tauri's HTTP plugin, as every
 * other request is, instead of a WebSocket from the web view.
 */
export class FetchHttpClient extends HttpClient {
  constructor(private readonly fetch: FetchLike) {
    super();
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    const { method, url, abortSignal } = request;
    if (method === undefined || url === undefined) {
      throw new TypeError('A request needs a method and a URL.');
    }
    if (abortSignal?.aborted === true) {
      throw new AbortError();
    }
    const controller = new AbortController();
    // Set by the timer, which TypeScript cannot see from here.
    const timeout = { passed: false };
    if (abortSignal !== undefined) {
      abortSignal.onabort = () => {
        controller.abort();
      };
    }
    const timer =
      request.timeout === undefined || request.timeout <= 0
        ? undefined
        : setTimeout(() => {
            timeout.passed = true;
            controller.abort();
          }, request.timeout);

    try {
      let response: Response;
      try {
        response = await this.fetch(url, {
          method,
          headers: { ...request.headers },
          body: request.content ?? null,
          signal: controller.signal,
        });
      } catch (error) {
        if (timeout.passed) {
          throw new TimeoutError();
        }
        if (controller.signal.aborted) {
          throw new AbortError();
        }
        throw error;
      }
      if (!response.ok) {
        throw new HttpError(response.statusText, response.status);
      }
      const content = request.responseType === 'arraybuffer' ? await response.arrayBuffer() : await response.text();
      return new HttpResponse(response.status, response.statusText, content);
    } finally {
      clearTimeout(timer);
      if (abortSignal !== undefined) {
        abortSignal.onabort = null;
      }
    }
  }
}
