import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageModelSelection } from '../server/image-models.mjs';
import { seedreamFixture, groupId, standard, dedicated } from './helpers/seedream.mjs';

const model = 'seedream-5.5';
const flare = 'gpt-image-2.6-flare';

test('Seedream is opt-in, scoped by group ID and never a global default', () => {
  for (const id of ['0', '1.2', 'abc', '-2', '1e2']) {
    assert.throws(() => createImageModelSelection(flare, undefined, id), /SEEDREAM_GROUP_ID/);
  }
  assert.throws(() => createImageModelSelection(model), /SEEDREAM_GROUP_ID/);
  assert.throws(() => createImageModelSelection(flare, [model]), /SEEDREAM_GROUP_ID/);
  assert.throws(() => createImageModelSelection(flare).select(model, groupId, true));
  const selection = createImageModelSelection(flare, undefined, String(groupId));
  assert.throws(() => selection.stored(flare, groupId));
  assert.throws(() => selection.stored(model, groupId));
  assert.equal(selection.select(model, groupId, true), model);
});

test('only the authenticated, eligible group advertises Seedream', async t => {
  const f = await seedreamFixture(t);
  const config = (await f.request('/api/config')).data;
  assert.equal(config.imageModels.some(item => item.id === model), false);
  const me = (await f.request('/api/me')).data;
  assert.deepEqual(me.imageModels, config.imageModels);
  assert.equal(me.groups[0].imageModels, undefined);
  assert.deepEqual(me.groups[1].imageModels, [{ id: model, label: 'Seedream 5.5' }]);
});

test('both square sizes send one native request, save the output and deduplicate', async t => {
  const f = await seedreamFixture(t);
  for (const [size, pixels] of [['1K', '1024x1024'], ['2K', '2048x2048']]) {
    const body = f.body({ size, aspectRatio: size === '1K' ? 'auto' : '1:1' });
    const before = f.calls.length;
    const result = await f.request('/api/jobs', body);
    assert.equal(result.status, 202);
    const job = await f.wait(result.data.job.id);
    assert.equal(job.status, 'done');
    assert.equal(job.groupId, groupId);
    assert.equal(job.model, model);
    assert.deepEqual(await f.downloaded(job), f.solid);
    assert.equal((await f.request('/api/jobs', body)).data.job.id, job.id);
    const events = f.app.store.db.prepare("SELECT model,group_id,quantity,status FROM site_usage_events WHERE source_id=? AND event_type='image_request'").all(job.id);
    assert.deepEqual(events.map(row => ({ ...row })), [{ model, group_id: groupId, quantity: 1, status: 'done' }]);
    assert.equal(f.calls.length, before + 1);
    assert.equal(f.calls.at(-1).path, '/v1/images/generations');
    assert.deepEqual(f.calls.at(-1).payload, { model, size: pixels, prompt: body.prompt, n: 1 });
  }
  assert.deepEqual([...f.keys.keys()], [groupId]);
});

test('invalid routes, inputs and cross-group requests cannot create keys or tasks', async t => {
  const f = await seedreamFixture(t);
  for (const patch of [
    { groupId: standard.id }, { imageModel: flare }, { imageModel: undefined }, { imageModel: 'seedream-5-pro' },
    { size: '4K' }, { size: 'custom' }, { aspectRatio: '16:9' }, { count: 0 }, { count: 2 },
    { pixelSize: { width: 512, height: 512 } }, { references: [{}] }, { useContext: true },
    { background: 'transparent' }, { prompt: '蓝色椅子，透明背景' }
  ]) {
    assert.equal((await f.request('/api/jobs', f.body(patch))).status, 400, JSON.stringify(patch));
  }
  for (const path of ['/api/chat', '/api/style-plans']) {
    for (const imageModel of [model, flare]) assert.equal((await f.request(path, f.body({ imageModel }))).status, 400);
  }
  assert.equal(f.keys.size, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.app.store.messages(f.body().threadId, 1).length, 0);
});

test('a missing or revoked group blocks submission and dispatch', async t => {
  let allowed = false;
  const f = await seedreamFixture(t, { groups: () => {
    const groups = allowed ? [dedicated] : [{ ...standard, name: dedicated.name }, { ...dedicated, status: 'inactive' }];
    allowed = false;
    return groups;
  } });
  assert.equal((await f.request('/api/me')).data.groups.some(group => group.imageModels), false);
  assert.equal((await f.request('/api/jobs', f.body())).status, 403);
  allowed = true;
  const queued = await f.request('/api/jobs', f.body());
  assert.equal(queued.status, 202);
  assert.equal((await f.wait(queued.data.job.id)).status, 'failed');
  assert.equal(f.keys.size, 0);
  assert.equal(f.calls.length, 0);
});

test('unknown upstream outcome cannot retry or fall back to GPT', async t => {
  const f = await seedreamFixture(t, { upstreamResponse: () => ({ status: 502, body: { error: { message: 'failed' } } }) });
  const request = f.body();
  const queued = await f.request('/api/jobs', request);
  const job = await f.wait(queued.data.job.id);
  assert.notEqual(job.status, 'done');
  assert.equal((await f.request('/api/jobs', request)).data.job.id, job.id);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].payload.model, model);
});
