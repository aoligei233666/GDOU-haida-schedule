import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkForAppUpdate } from '../../src/services/updateService.ts';

const repo = 'https://github.com/aoligei233666/GDOU-haida-schedule';
const tag = (version, extra = {}) => ({
  tag_name: version,
  name: version,
  html_url: repo + '/releases/tag/' + version,
  assets: [],
  ...extra,
});

test('404 list fallback never offers prereleases or drafts on either platform', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = String(input);
    if (url.endsWith('/releases/latest')) return new Response('', { status: 404 });
    assert.match(url, /\/releases\?per_page=/);
    return Response.json([
      tag('v2.0.6', { prerelease: true }),
      tag('v2.0.5', { draft: true }),
      tag('v2.0.4', { prerelease: false, draft: false }),
    ]);
  });
  for (const platform of ['android', 'ios']) {
    const result = await checkForAppUpdate('2.0.3', platform);
    assert.equal(result.latestVersion, '2.0.4');
    assert.equal(result.hasUpdate, true);
  }
});

test('404 list fallback with only draft and prerelease entries reports no stable update', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input) => {
    if (String(input).endsWith('/releases/latest')) return new Response('', { status: 404 });
    return Response.json([tag('v2.0.5', { prerelease: true }), tag('v2.0.4', { draft: true })]);
  });
  const result = await checkForAppUpdate('2.0.3', 'android');
  assert.equal(result.latestVersion, '2.0.3');
  assert.equal(result.hasUpdate, false);
  assert.equal(result.assetName, null);
});
