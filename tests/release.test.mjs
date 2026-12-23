import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {readManifest, RELEASE, safeUint64} from '../js/patch-core.js';

const read = name => readFile(new URL('../' + name, import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('published patch matches the website, release metadata and payload hashes', async () => {
  const file = 'assets/kaido-' + RELEASE.version + '.kpatch';
  const patch = await read(file);
  const {manifest, bodyOffset} = await readManifest(new Blob([patch]));
  assert.equal(manifest.input.game_id, 'SLPM-66022');
  assert.equal(manifest.requires_original_iso, true);
  assert.equal(manifest.contains_full_iso, false);
  assert.equal(digest(patch), RELEASE.patchSha256);
  assert.equal(digest(patch.subarray(bodyOffset)), RELEASE.payloadSha256);
  assert.deepEqual(JSON.parse(await read('assets/patch-manifest.json')), {
    ...manifest, patch_size: patch.length, patch_sha256: RELEASE.patchSha256
  });
  assert.equal(JSON.parse(await read('package.json')).version, RELEASE.version);
  const html = (await read('index.html')).toString();
  assert.ok(html.includes('href="' + file + '"'));
  assert.ok(html.includes(RELEASE.outputSha256));
  assert.ok(html.includes(RELEASE.inputSha256));
});

test('all 71 Japanese PSS files and their sector padding use original bytes at identical offsets', async () => {
  // SLPM-66022 ISO9660: MOV starts at LBA 2530, BUILD.DAT at LBA 1372609.
  const start = 2530 * 2048, end = 1372609 * 2048;
  const patch = await read('assets/kaido-' + RELEASE.version + '.kpatch');
  const {bodyOffset} = await readManifest(new Blob([patch]));
  const stream = inflateSync(patch.subarray(bodyOffset), {maxOutputLength: 32 * 1024 ** 2});
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let offset = 0, output = 0, copied = 0;
  const readLength = () => {const n = safeUint64(view, offset); offset += 8; return n;};
  while (true) {
    const op = String.fromCharCode(view.getUint8(offset++));
    if (op === 'E') break;
    assert.ok(['C','L','Z'].includes(op));
    const source = op === 'C' ? readLength() : null;
    const size = readLength();
    assert.ok(size > 0 && size <= RELEASE.outputSize - output);
    if (op === 'C') assert.ok(source <= RELEASE.inputSize - size);
    if (op === 'L') offset += size;
    const overlap = Math.min(output + size, end) - Math.max(output, start);
    if (overlap > 0) {
      assert.equal(op, 'C', 'movie data must come from the original ISO');
      assert.equal(source, output, 'movie sector was redirected');
      copied += overlap;
    }
    output += size;
  }
  assert.equal(offset, stream.length);
  assert.equal(output, RELEASE.outputSize);
  assert.equal(copied, end - start);
});
