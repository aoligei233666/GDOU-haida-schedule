import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveReleaseTag, syncAltStoreIpaSize } from '../release-metadata.mjs';

test('release tag comes from the triggering file, not a later main version', () => {
  const triggering = { expo: { version: '2.0.2' } };
  assert.equal(resolveReleaseTag(triggering, 'refs/heads/main'), 'v2.0.2');
  assert.equal(resolveReleaseTag(triggering, 'refs/tags/v2.0.2'), 'v2.0.2');
  assert.throws(() => resolveReleaseTag(triggering, 'refs/tags/v2.0.1'), /does not match/);
  assert.throws(() => resolveReleaseTag({ expo: { version: '2.0' } }), /Invalid/);
});

test('historical release updates only its own AltStore row and is idempotent', () => {
  const app = { version: '2.1.0', size: 42, versions: [{ version: '2.0.2', size: 20 }] };
  const source = { apps: [app] };
  assert.equal(syncAltStoreIpaSize(source, '2.0.2', 25), true);
  assert.equal(app.size, 42);
  assert.equal(app.versions[0].size, 25);
  assert.equal(syncAltStoreIpaSize(source, '2.0.2', 25), false);
  assert.equal(syncAltStoreIpaSize(source, '1.0.1', 20), false);
});

test('active release updates both views and rejects a nonpositive file size', () => {
  const entry = { version: '2.0.2', size: 20 };
  const app = { version: entry.version, size: 20, versions: [entry] };
  const source = { apps: [app] };
  assert.equal(syncAltStoreIpaSize(source, entry.version, 30), true);
  assert.equal(app.size, 30);
  assert.equal(entry.size, 30);
  assert.throws(() => syncAltStoreIpaSize(source, entry.version, 0), /Invalid IPA size/);
});
