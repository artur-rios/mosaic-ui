// The `mosaic` executable's entry point: everything it does is in run(), which the tests call directly.
import { homedir } from 'node:os';

import { run } from './program';
import { createNodeServices } from './services';

void run(process.argv.slice(2), {
  services: createNodeServices({ env: process.env, platform: process.platform, homedir: homedir() }),
  streams: {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
}).then((exitCode) => {
  process.exitCode = exitCode;
});
