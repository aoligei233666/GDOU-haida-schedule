import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { GpaSummary, GradeItem } from '../types/models';
import { buildSanitizedTranscriptCsv, buildSanitizedTranscriptText } from './transcriptBuilder';

export { buildSanitizedTranscriptCsv, buildSanitizedTranscriptText };

function formatLocalDateStamp(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export async function exportSanitizedTranscript(
  grades: GradeItem[],
  summary: GpaSummary,
  format: 'csv' | 'txt'
): Promise<{ fileUri: string; shared: boolean }> {
  const stamp = formatLocalDateStamp();
  const isCsv = format === 'csv';
  const fileName = isCsv ? `gdou-transcript-${stamp}.csv` : `gdou-transcript-${stamp}.txt`;
  const content = isCsv
    ? buildSanitizedTranscriptCsv(grades, summary)
    : buildSanitizedTranscriptText(grades, summary);

  const file = new File(Paths.cache, fileName);
  await file.write(content);
  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(file.uri, {
      mimeType: isCsv ? 'text/csv' : 'text/plain',
      UTI: isCsv ? 'public.comma-separated-values-text' : 'public.plain-text',
      dialogTitle: isCsv ? '导出脱敏成绩单表格 (.csv)' : '导出脱敏成绩单文本 (.txt)',
    });
    return { fileUri: file.uri, shared: true };
  }
  return { fileUri: file.uri, shared: false };
}
