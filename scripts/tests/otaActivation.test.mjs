// node --test scripts/tests/otaActivation.test.mjs (no network or device required)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

const active = 'active-ota.json';
const pending = 'active-ota.pending.json';
const previous = 'active-ota.previous.json';
const staging = 'staging-ota.tmp';
const baseUrl = 'https://github.com/aoligei233666/GDOU-haida-schedule/releases/download/';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Run the actual TS service without loading React Native or opening any network socket.
function compile(name) {
  const url = new URL('../../src/services/' + name + '.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return compileFunction(outputText, ['exports', 'require', 'fetch'], { filename: url.pathname });
}
const modules = ['auth/httpClient', 'otaActivation', 'otaCrypto', 'updateService', 'otaUpdateService'].map(
  name => [name, compile(name)]
);

function fixture(os) {
  const disk = new Map();
  const f = { disk, fault: '', reloads: 0, downloads: 0 };
  const payload = Buffer.alloc(40960, os === 'ios' ? 10 : 20);
  class Directory {
    get exists() { return true; }
    delete() {
      assert.ok(!disk.has(pending), 'clear must invalidate the journal before recursive deletion');
      disk.clear();
    }
  }
  class File {
    constructor(_, name) { this.name = name; }
    get exists() { return disk.has(this.name); }
    get size() { return disk.get(this.name)?.length ?? 0; }
    delete() { disk.delete(this.name); }
    textSync() { return disk.get(this.name).toString(); }
    writeSync(text) {
      const partial = f.fault === 'ENOSPC' || f.fault === 'truncated';
      disk.set(this.name, Buffer.from(partial ? text.slice(0, 8) : text));
      if (f.fault === 'ENOSPC') throw Error('ENOSPC');
    }
    moveSync(dest) {
      assert.ok(this.exists);
      assert.ok(!dest.exists, 'must never overwrite a live file');
      if (f.fault === this.name) throw Error('move failed: ' + this.name);
      if (f.fault === 'double-failure' && dest.name === active) throw Error('move failed twice');
      if (f.fault === 'partial-move' && this.name === pending) {
        disk.set(dest.name, Buffer.from('{'));
        throw Error('partial move');
      }
      disk.set(dest.name, disk.get(this.name));
      this.delete();
      this.name = dest.name; // Expo moves mutate the original file handle.
    }
    async digest(algo) {
      assert.equal(algo, 'SHA-256');
      return hash(disk.get(this.name));
    }
    static createDownloadTask(_, file) {
      f.downloads++;
      return { downloadAsync: async () => {
        disk.set(file.name, Buffer.from(payload));
        return file;
      } };
    }
  }
  const deps = {
    '../../constants/gdouEndpoints': { extractSafeHostname: url => new URL(url).hostname },
    './types': { DEFAULT_REQUEST_TIMEOUT_MS: 30000 },
    'expo-file-system': { Directory, File, Paths: { document: 'docs' } },
    'expo-intent-launcher': {}, 'expo-sharing': {}, 'react-native': { Platform: { OS: os } },
    './gdouNativeBridge': { invokeNativeBridge: async ({ action }) => {
      if (action === 'ota/reload') f.reloads++;
      return { ok: true, nativeVersion: '1.0.0', nativeBuild: '10', otaSupported: true };
    } },
  };
  for (const [name, run] of modules) {
    const exports = {};
    run(exports, key => {
      assert.ok(Object.hasOwn(deps, key), 'unexpected dependency: ' + key);
      return deps[key];
    }, async () => ({ ok: true, json: async () => f.manifest }));
    deps['./' + name] = exports;
  }
  f.api = deps['./otaUpdateService'];
  f.recover = () => deps['./otaActivation'].recoverOtaState(name => new File(null, name));
  f.apply = (version = '1.0.1', opts = {}) => {
    const prefix = baseUrl + 'v' + version + '/haida-schedule-v' + version;
    f.manifest = { version, [os]: { sha256: hash(payload) }, minNativeRuntimeVersion: 4 };
    return f.api.downloadAndApplyGithubOtaUpdate({
      targetVersion: version, currentRunningVersion: '1.0.0', fallbackNativeBuild: '10',
      otaDownloadUrl: prefix + '-' + os + '-ota.jsbundle',
      otaManifestUrl: prefix + '-ota-manifest.json', ...opts,
    });
  };
  f.seed = (slot, extra = {}) => {
    const old = Buffer.alloc(40960, 7);
    disk.set(slot, old);
    disk.set(active, Buffer.from(JSON.stringify({
      bundleFileName: slot, otaVersion: '1.0.0', confirmed: true, bootAttempts: 0,
      baseNativeVersion: '1.0.0', baseNativeBuild: '10', sha256: hash(old), ...extra,
    })));
  };
  return f;
}

for (const os of ['ios', 'android']) {
  const [a, b] = os === 'ios'
    ? ['main.jsbundle', 'main.next.jsbundle']
    : ['index.android.bundle', 'index.next.android.bundle'];

  for (const fault of ['ENOSPC', 'truncated', staging, active, pending, 'partial-move']) {
    test(os + ': preserve committed metadata and active bytes on ' + fault, async () => {
      for (const slot of [a, b]) {
        const f = fixture(os);
        f.seed(slot);
        const old = Buffer.from(f.disk.get(slot));
        const state = Buffer.from(f.disk.get(active));
        f.fault = fault;
        await assert.rejects(f.apply(), /ENOSPC|写入不完整|move failed|partial move/);
        assert.deepEqual(f.disk.get(slot), old);
        assert.deepEqual(f.disk.get(active), state);
        assert.ok(!f.disk.has(pending));
        assert.equal(f.reloads, 0);
        f.fault = '';
        await f.apply();
        const next = f.api.readActiveOtaState();
        assert.equal(next.bundleFileName, slot === a ? b : a);
        assert.equal(next.confirmed, false);
        assert.equal(next.bootAttempts, 0);
        assert.equal(next.sha256, hash(f.disk.get(next.bundleFileName)));
        assert.deepEqual(f.disk.get(slot), old);
      }
    });
  }

  test(os + ': no first-install failure can publish a candidate or revive a stale backup', async () => {
    for (const fault of ['ENOSPC', 'truncated', staging, pending, 'partial-move']) {
      const f = fixture(os);
      f.disk.set(previous, Buffer.from('{"bundleFileName":"stale","otaVersion":"0.0.1"}'));
      f.fault = fault;
      await assert.rejects(f.apply(), /ENOSPC|写入不完整|move failed|partial move/);
      f.recover();
      assert.equal(f.api.readActiveOtaState(), null);
      assert.ok(!f.disk.has(active));
      assert.ok(!f.disk.has(a) && !f.disk.has(b) && !f.disk.has(staging));
      assert.equal(f.reloads, 0);
    }
  });

  test(os + ': interrupted publish and failed immediate restore recover only the previous slot', async () => {
    const f = fixture(os);
    f.seed(a);
    const state = Buffer.from(f.disk.get(active));
    f.fault = 'double-failure';
    await assert.rejects(f.apply(), /move failed twice/);
    assert.ok(!f.disk.has(active) && f.disk.has(previous) && f.disk.has(pending));
    f.fault = '';
    f.recover();
    assert.deepEqual(f.disk.get(active), state);
    assert.equal(f.api.readActiveOtaState().sha256, hash(f.disk.get(a)));
    assert.ok(!f.disk.has(previous) && !f.disk.has(pending));
  });

  test(os + ': confirmation is journaled, manual rollback never revives an old backup', async () => {
    const f = fixture(os);
    f.seed(b, { confirmed: false, bootAttempts: 1 });
    const state = Buffer.from(f.disk.get(active));
    f.fault = 'ENOSPC';
    f.api.confirmActiveOtaBootIfNeeded();
    assert.deepEqual(f.disk.get(active), state);
    f.fault = '';
    f.api.confirmActiveOtaBootIfNeeded();
    assert.equal(f.api.readActiveOtaState().confirmed, true);
    f.disk.set(previous, state);
    f.disk.set(pending, Buffer.from('{}'));
    await f.api.clearOtaAndRollbackToEmbedded();
    assert.equal(f.disk.size, 0);
    f.disk.set(previous, state); // A leftover backup alone must remain inert.
    f.recover();
    assert.equal(f.api.readActiveOtaState(), null);
  });

  test(os + ': simultaneous activation and rollback are excluded, and slot count stays bounded', async () => {
    const f = fixture(os);
    const first = f.apply();
    await Promise.all([
      assert.rejects(f.apply(), /正在进行/),
      assert.rejects(f.api.clearOtaAndRollbackToEmbedded(), /正在进行/),
      first,
    ]);
    assert.equal(f.downloads, 1);
    assert.equal(f.reloads, 1);
    assert.equal(f.api.readActiveOtaState().bundleFileName, a);
    await f.apply('1.0.2');
    assert.equal(f.api.readActiveOtaState().bundleFileName, b);
    await f.apply('1.0.3');
    assert.equal(f.api.readActiveOtaState().bundleFileName, a);
    assert.deepEqual(new Set(f.disk.keys()), new Set([a, b, active]));
  });
}

// Keep the native startup contract aligned with JS, including partial directory deletion.
for (const [os, path, mustRequire, invalidate, limit, rollback] of [
  ['android', 'android/MainApplication.kt',
    '!pending.isFile || !previous.isFile || !previous.renameTo(stateFile)',
    'pending.exists() && !pending.delete()', 'attempts >= MAX_UNCONFIRMED_BOOTS',
    'otaDir.deleteRecursively()'],
  ['ios', 'ios/GdouEphemeralNetworking.swift',
    'guard fm.fileExists(atPath: pending.path), fm.fileExists(atPath: previous.path)',
    'try fm.removeItem(at: pending)', 'attempts >= maxUnconfirmedBoots',
    'fm.removeItem(at: otaDir)'],
]) {
  test(os + ': native two-strike rollback invalidates recovery before deleting state', () => {
    const source = readFileSync(new URL('../../plugins/native/' + path, import.meta.url), 'utf8');
    const journal = source.indexOf(mustRequire);
    const invalidateAt = source.indexOf(invalidate, journal);
    const attempts = source.indexOf(limit, invalidateAt);
    const deletion = source.indexOf(rollback, attempts);
    assert.ok(journal >= 0 && journal < invalidateAt && invalidateAt < attempts && attempts < deletion);
    assert.ok(source.includes('"' + pending + '"') && source.includes('"' + previous + '"'));
  });
}
