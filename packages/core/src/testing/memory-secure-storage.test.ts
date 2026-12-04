import { describeSecureStorageContract } from './secure-storage-contract';
import { MemorySecureStorage } from './memory-secure-storage';

describeSecureStorageContract('MemorySecureStorage', () => Promise.resolve(new MemorySecureStorage()));
