// Duration and file size texts (src/renderer/shared/media-format.js). A classic browser
// script that reads the UI language once at load, so each language gets its own context.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(path.join(ROOT, 'src/renderer/shared/media-format.js'), 'utf8');
function load(lang) {
    const window = { CopyBoardI18n: { lang } };
    vm.runInNewContext(source, { window });
    return window.CopyBoardMedia;
}
const tr = load('tr');
const en = load('en');

test('duration', () => {
    assert.equal(tr.duration(8.4), '0:08');
    assert.equal(tr.duration(0.2), '0:01', 'a recording is never "0:00"');
    assert.equal(tr.duration(59.6), '1:00');
    assert.equal(tr.duration(3725), '1:02:05');
});

test('unknown duration or size stays empty instead of showing a zero', () => {
    for (const v of [0, undefined, null, -1, NaN]) {
        assert.equal(tr.duration(v), '');
        assert.equal(tr.size(v), '');
    }
});

test('size picks the unit and the decimal mark of the language', () => {
    assert.equal(tr.size(300), '1 KB');
    assert.equal(tr.size(15413), '15 KB');
    assert.equal(tr.size(1396736), '1,3 MB');
    assert.equal(en.size(1396736), '1.3 MB');
    assert.equal(tr.size(1023 * 1024), '1 MB');
    assert.equal(tr.size(2.5 * 1024 ** 3), '2,5 GB');
});
