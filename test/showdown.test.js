'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Tracker, splitFrame } = require('../src/showdown');

test('splitFrame handles SockJS and raw frames', () => {
  assert.deepStrictEqual(splitFrame('a["x","y"]'), ['x', 'y']);
  assert.deepStrictEqual(splitFrame('o'), []);
  assert.deepStrictEqual(splitFrame('>battle-1\n|init|battle'), ['>battle-1\n|init|battle']);
});

test('tracks user and finishes a battle after the win line', async () => {
  const got = { user: '', lines: 0, fin: null };
  const t = new Tracker({ onUser: (u) => (got.user = u), onLines: (p) => (got.lines += p.lines.length), onFinished: (p) => (got.fin = p), finishDelay: 20 });
  t.frame('a["|updateuser| Tester|1|1|{}"]');
  assert.strictEqual(got.user, 'Tester');
  t.frame(JSON.stringify(['>battle-gen9championsvgc2026regmd-1\n|init|battle\n|player|p1|Tester|1|\n|player|p2|Rival|2|\n|tier|[Gen 9 Champions] VGC 2026 Reg M-D\n|request|{"side":{}}\n|turn|1']).replace(/^/, 'a'));
  t.frame('>battle-gen9championsvgc2026regmd-1\n|win|Tester');
  t.frame('>battle-gen9championsvgc2026regmd-1\n|raw|Tester\'s rating: 1200 &rarr; <strong>1216</strong>');
  assert.strictEqual(got.fin, null);
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(got.fin);
  assert.strictEqual(got.fin.user, 'Tester');
  assert.match(got.fin.log, /\|win\|Tester/);
  assert.match(got.fin.log, /1216/);
  assert.doesNotMatch(got.fin.log, /\|request\|/);
});

test('ignores lines for rooms it never saw open', () => {
  let n = 0;
  const t = new Tracker({ onLines: () => n++ });
  t.frame('>battle-x\n|turn|3');
  assert.strictEqual(n, 0);
});

test('detecta el enlace de la replay subida', () => {
  const got = [];
  const t = new Tracker({ onReplay: (p) => got.push(p.id) });
  t.frame('a["|popup||html|<p>Your replay has been uploaded! It\'s available at:</p><p><a href=\\"https://replay.pokemonshowdown.com/gen9championsvgc2026regmd-2345678-abcdefpw\\">link</a></p>"]');
  assert.deepEqual(got, ['gen9championsvgc2026regmd-2345678-abcdefpw']);
});
