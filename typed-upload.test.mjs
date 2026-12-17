import assert from 'node:assert/strict';
import test from 'node:test';
import {typedWithUpload} from './upload.mjs';

test('what he types in front of an upload is his, the pasted report is not', () => {
  assert.equal(typedWithUpload('@"/up/a-HONE-START-return-1.zip" Run Neon full-time, start an extra sonnet medium Neon runner.\n\n\n\nI\'ve completed the 05-HONE-START work packet.'), 'Run Neon full-time, start an extra sonnet medium Neon runner.');
  assert.equal(typedWithUpload('@"/up/b-HONE-SIZE-return-1.zip" I\'ve completed the 03-HONE-SIZE package size reductions.\nImageMagick convert is absent.'), '');
  assert.equal(typedWithUpload('@"/up/c.zip" I\'ve completed the packet.\n\nMore.'), '');
  assert.equal(typedWithUpload('@"/up/d.zip" Your return packet is packaged.\n\nRun the checks.'), '');
  assert.equal(typedWithUpload('no upload here'), '');
});
