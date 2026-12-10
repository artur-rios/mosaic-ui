// A stand-in for a calendar provider in the end-to-end suite, run in its own container (support/environment.ts) on the
// network mosaic-api is on, by the name `calendar`. It serves the iCalendar feeds the journeys publish:
//   - GET /feeds/{name}.ics answers the feed last published under that name, as text/calendar; 404 before any;
//   - PUT /feeds/{name}.ics publishes the request's body as that feed, replacing the one before.
// mosaic-api reaches it as http://calendar:8080, which MOSAIC_CALENDAR_FEED_TEST_HOSTS lets through in the E2E
// environment alone; the journeys and the CLI reach it at its published port (MOSAIC_E2E_CALENDAR_URL).
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { stdout } from 'node:process';
import { URL } from 'node:url';

const feeds = new Map();
const FEED = /^\/feeds\/([A-Za-z0-9-]{1,100})\.ics$/u;

createServer((request, response) => {
  const name = FEED.exec(new URL(request.url ?? '/', 'http://calendar').pathname)?.[1];
  if (name === undefined) {
    response.writeHead(404).end();
    return;
  }
  if (request.method === 'PUT') {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      feeds.set(name, Buffer.concat(chunks));
      response.writeHead(204).end();
    });
    return;
  }
  const feed = feeds.get(name);
  if (request.method !== 'GET' || feed === undefined) {
    response.writeHead(request.method === 'GET' ? 404 : 405).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Length': feed.length });
  response.end(feed);
}).listen(8080, () => {
  stdout.write('fake calendar listening\n');
});
