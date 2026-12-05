import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { PersistedAppData } from '../types/models';
import {
  BACKUP_FORMAT_TAG,
  buildZeroRetentionBackupEnvelope,
  GdouLocalBackupEnvelope,
  parseAndValidateBackupJson,
} from './backupCodec';

export { BACKUP_FORMAT_TAG, buildZeroRetentionBackupEnvelope, parseAndValidateBackupJson };
export type { GdouLocalBackupEnvelope };

function formatLocalDateStamp(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  const globalBuf = (
    globalThis as { Buffer?: { byteLength: (s: string, enc?: string) => number } }
  ).Buffer;
  if (globalBuf && typeof globalBuf.byteLength === 'function') {
    return globalBuf.byteLength(text, 'utf8');
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i++;
    if (cp <= 0x7f) bytes += 1;
    else if (cp <= 0x7ff) bytes += 2;
    else if (cp <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

export async function exportFullLocalBackupFile(
  data: PersistedAppData
): Promise<{ fileUri: string; byteSize: number; shared: boolean }> {
  const envelope = buildZeroRetentionBackupEnvelope(data);
  const json = JSON.stringify(envelope, null, 2);
  const byteSize = utf8ByteLength(json);
  const stamp = formatLocalDateStamp();
  const fileName = `haida-schedule-${stamp}.gdoubackup.json`;
  const file = new File(Paths.cache, fileName);
  await file.write(json);

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(file.uri, {
      mimeType: 'application/json',
      UTI: 'public.json',
      dialogTitle: '保存或发送海大课表全量无凭据备份',
    });
    return { fileUri: file.uri, byteSize, shared: true };
  }
  return { fileUri: file.uri, byteSize, shared: false };
}
