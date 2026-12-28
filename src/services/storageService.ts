import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizePersistedData } from './persistedData';
import { PersistedAppData } from '../types/models';
import {
  buildTermArchiveKey,
  createInitialAppData,
  mergeCourseCustomizations,
  SCHEMA_VERSION,
  snapshotActiveTermToArchive,
  switchToArchivedTerm,
  utf8ByteLength,
} from './storageHelpers';
import {
  findForbiddenCredentialKeys,
  FORBIDDEN_CREDENTIAL_KEYS,
  sanitizeForZeroRetention,
} from './zeroRetentionSanitizer';

export {
  buildTermArchiveKey,
  createInitialAppData,
  findForbiddenCredentialKeys,
  FORBIDDEN_CREDENTIAL_KEYS,
  mergeCourseCustomizations,
  sanitizeForZeroRetention,
  SCHEMA_VERSION,
  snapshotActiveTermToArchive,
  switchToArchivedTerm,
};

const STORAGE_KEY = '@gdou_schedule_data_v1';
let saveWriteQueue: Promise<void> = Promise.resolve();

export async function loadPersistedData(): Promise<PersistedAppData> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  return raw === null ? createInitialAppData() : normalizePersistedData(JSON.parse(raw));
}

export async function savePersistedData(data: PersistedAppData): Promise<void> {
  const sanitized = sanitizeForZeroRetention(data);
  const serialized = JSON.stringify(sanitized);
  const task = saveWriteQueue
    .catch(() => undefined)
    .then(() => AsyncStorage.setItem(STORAGE_KEY, serialized));
  saveWriteQueue = task;
  return task;
}

export function clearAllLocalData(): Promise<void> {
  const task = saveWriteQueue
    .catch(() => undefined)
    .then(() => AsyncStorage.removeItem(STORAGE_KEY));
  saveWriteQueue = task;
  return task;
}

export async function auditLocalStorageZeroCredentials(): Promise<{
  hasStoredData: boolean;
  byteSize: number;
  credentialKeysFound: string[];
}> {
  await saveWriteQueue;
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (raw === null) {
    return { hasStoredData: false, byteSize: 0, credentialKeysFound: [] };
  }
  const found = findForbiddenCredentialKeys(JSON.parse(raw));
  return {
    hasStoredData: true,
    byteSize: utf8ByteLength(raw),
    credentialKeysFound: found,
  };
}
