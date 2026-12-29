import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

// Phones cache each file separately, so an untagged file could be a leftover from the previous release.
test('every script and stylesheet is loaded with the same version', () => {
    const files = ['index.html', 'app.js', 'evenings.js', 'score.js', 'api.js'].map(read).join('\n');
    const links = [...files.matchAll(/(?:from '|src="|href=")([^'"]+\.(?:js|css))(\?v=\d+)?['"]/g)];
    assert.equal(links.length, 7);
    assert.ok(links[0][2]);
    assert.equal(new Set(links.map(([, , version]) => version)).size, 1);
});
