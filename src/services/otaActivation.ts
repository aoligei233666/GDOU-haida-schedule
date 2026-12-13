import type { File } from 'expo-file-system';

// Expo overwrite moves unlink the destination first. Use same-directory,
// non-overwriting moves and never write directly to the active state or payload.
export const ACTIVE_STATE_FILE = 'active-ota.json';
const BACKUP = 'active-ota.previous.json';
const PENDING = 'active-ota.pending.json';
type OpenFile = (name: string) => File;

function discard(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort cleanup must not turn a committed update into a reported failure.
  }
}

/** A backup alone is stale, not permission to undo an intentional rollback. */
export function recoverOtaState(open: OpenFile): void {
  const active = open(ACTIVE_STATE_FILE);
  if (!active.exists && open(PENDING).exists && open(BACKUP).exists) {
    open(BACKUP).moveSync(active);
    discard(open(PENDING));
  }
}

/** Remove the transaction marker first, even if recursive deletion later fails. */
export function invalidateOtaJournal(open: OpenFile): void {
  for (const name of [PENDING, BACKUP]) {
    const file = open(name);
    if (file.exists) file.delete();
  }
}

/** Journal both activation and successful boot confirmation. */
export function commitOtaState(open: OpenFile, state: object, prepareBundle?: () => void): void {
  recoverOtaState(open);
  invalidateOtaJournal(open);
  const pending = open(PENDING);
  const encoded = JSON.stringify(state, null, 2);
  let publishing = false;
  try {
    pending.writeSync(encoded);
    if (pending.textSync() !== encoded) throw new Error('热更新状态写入不完整');
    prepareBundle?.();
    const active = open(ACTIVE_STATE_FILE);
    if (active.exists) active.moveSync(open(BACKUP));
    publishing = true;
    pending.moveSync(open(ACTIVE_STATE_FILE));
  } catch (error) {
    // Expo moves mutate the source handle. Re-open paths for every recovery action.
    // If restoration itself fails, leave both markers for the next native launch.
    const active = open(ACTIVE_STATE_FILE);
    if (publishing && active.exists) active.delete();
    recoverOtaState(open);
    discard(open(PENDING));
    throw error;
  }
  discard(open(BACKUP));
}

/** Keep at most two sibling bundles; the legacy runtime-4 basename is slot A. */
export function activateVerifiedOta(
  open: OpenFile,
  platform: string,
  staged: File,
  state: object
): void {
  recoverOtaState(open);
  const active = open(ACTIVE_STATE_FILE);
  const current = active.exists ? JSON.parse(active.textSync()).bundleFileName : null;
  const [a, b] = platform === 'ios'
    ? ['main.jsbundle', 'main.next.jsbundle']
    : ['index.android.bundle', 'index.next.android.bundle'];
  if (active.exists && current !== a && current !== b) {
    throw new Error('无法识别已有热更新文件，请先回退至内置版本');
  }
  const target = current === a ? b : a;
  try {
    commitOtaState(open, { ...state, bundleFileName: target }, () => {
      const inactive = open(target);
      if (inactive.exists) inactive.delete();
      staged.moveSync(inactive);
    });
  } catch (error) {
    // This handle follows the candidate into the inactive slot, never the old bundle.
    discard(staged);
    throw error;
  }
}
