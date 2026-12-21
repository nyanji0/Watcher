'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { once } = require('node:events');

test('queue, routing and serial execution', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'watcher.js');
  fs.writeFileSync(script, fs.readFileSync(require.resolve('./watcher'), 'utf8')
    .replace('vibe-watcher', 'vibe-test-' + process.pid));
  const file = path.join(dir, 'queue.json');
  const read = () => JSON.parse(fs.readFileSync(file));
  const write = jobs => fs.writeFileSync(file, JSON.stringify(jobs));
  const spawn = cp.spawn;
  const first = spawn(process.execPath, [script]);
  try {
    await once(first.stdout, 'data');
    assert.deepEqual(read(), []);
    const second = cp.spawnSync(process.execPath, [script], { timeout: 4000 });
    assert.match(String(second.stderr), /Watcher already running/);
  } finally {
    first.kill();
    await once(first, 'close');
  }

  fs.writeFileSync(path.join(dir, 'task.md'), 'test prompt');
  const job = { project: dir, packet: 'task.md', status: 'pending' };
  write([job, { ...job, agent: 'gemini' }, { ...job, agent: 'ollama' }]);
  let calls = 0;
  t.mock.method(cp, 'spawn', (exe, args, opts) => {
    assert.match(exe, /codex.exe$/);
    assert.equal(args[0], 'exec');
    assert.match(args[1], /task.md/);
    assert.equal(opts.cwd, dir);
    assert.equal(read()[0].status, 'running');
    write([...read(), job]);
    calls++;
    return spawn(process.execPath, ['-e', "console.log('ok')"], opts);
  });
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: process.env.OLLAMA_MODEL || 'local' }] });
    assert.equal(JSON.parse(opts.body).prompt, 'test prompt');
    return Response.json({ response: 'review' });
  });
  const { runNext } = require(script);
  await runNext();
  assert.equal(calls, 1);
  assert.equal(read()[0].output.trim(), 'ok');
  await runNext();
  await runNext();
  assert.equal(fs.readFileSync(read()[2].result, 'utf8'), 'review');
  await runNext({ codex: () => { throw Error('failure'); } });
  assert.equal(await runNext(), false);
  assert.deepEqual(read().map(j => j.status), ['done', 'waiting_agent', 'done', 'failed']);
  assert.ok(read().every(j => j.startedAt && j.finishedAt && j.output));
});
