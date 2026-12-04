import packageJson from '../package.json';

/** The CLI's version: the workspace's release version, which `mosaic --version` and `mosaic about` report. */
export const version: string = packageJson.version;
