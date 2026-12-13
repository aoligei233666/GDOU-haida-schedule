import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Use the version of the triggering source, never the potentially newer main branch.
export function resolveReleaseTag(releaseConfig, ref = '') {
  const version = releaseConfig?.expo?.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Invalid Expo release version');
  }
  const tag = `v${version}`;
  if (ref.startsWith('refs/tags/') && ref !== `refs/tags/${tag}`) {
    throw new Error(`Release tag ${ref.slice('refs/tags/'.length)} does not match app.json (${tag})`);
  }
  return tag;
}

// main may have advanced while the native builds were running. Never overwrite
// the top-level IPA size if it describes a different release.
export function syncAltStoreIpaSize(source, version, size) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid IPA size');
  const app = source?.apps?.[0];
  if (!app) return false;
  const entry = (app.versions || []).find(v => v.version === version);
  let changed = false;
  if (entry && entry.size !== size) {
    entry.size = size;
    changed = true;
  }
  if (app.version === version && app.size !== size) {
    app.size = size;
    changed = true;
  }
  return changed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, file, arg, size] = process.argv.slice(2);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (command === 'tag') {
    console.log(resolveReleaseTag(data, arg));
  } else if (command === 'altstore') {
    if (syncAltStoreIpaSize(data, arg, Number(size))) {
      writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    }
  } else {
    throw new Error('Expected tag or altstore');
  }
}
