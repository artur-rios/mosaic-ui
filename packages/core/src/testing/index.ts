// Test doubles of the core's interfaces (the Testing Specification, §6.2), and the contract suites that keep them
// honest: each runs against the fake and against every real implementation. Imported by tests only.
export * from './fake-clock';
export * from './fake-live-connection';
export * from './key-replacement-world';
export * from './memory-pairing';
export * from './memory-record-store';
export * from './memory-remote';
export * from './memory-secure-storage';
export * from './memory-sync-items';
export * from './memory-vault-store';
export * from './recording-notifier';
export * from './remote-contract';
export * from './sample-vault';
export * from './secure-storage-contract';
export * from './unlocked-vault';
export * from './vault-store-contract';
export * from './fake-dropbox';
export * from './fake-dropbox-client';
