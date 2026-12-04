// A stand-in for Heimdall in the end-to-end suite, run in its own container (support/environment.ts): it answers
// the readiness check mosaic-api asks Heimdall for, and nothing else, since no journey of the foundation signs in.
import { createServer } from 'node:http';
import { stdout } from 'node:process';

createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/healthcheck/ready') {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"Healthy"}');
    return;
  }
  response.writeHead(404).end();
}).listen(8080, () => {
  stdout.write('fake Heimdall listening on 8080\n');
});
