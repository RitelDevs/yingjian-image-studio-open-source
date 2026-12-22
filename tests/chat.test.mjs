import { STYLE_CATALOG } from '../shared/style-catalog.mjs';
import { createImageModelSelection } from '../server/image-models.mjs';
import { createChatModelSelection } from '../server/chat-models.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createApplication } from '../server/index.mjs';
import { createGateway } from '../server/gateway.mjs';
import { parseChatAnswer } from '../server/chat-planner.mjs';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/fJkAAAAASUVORK5CYII=';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const answer = (prompt = '蓝色椅子，白色背景，写实摄影。') => JSON.stringify({ reply: '已整理好方案，请确认。', ready: true, prompt });

async function fixture(options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'studio-chat-test-'));
  const calls = { chats: [], images: [] };
  const keys = new Map();
  const groups = [{ id: 2, name: '本地测试', platform: 'openai', allow_image_generation: true }];
  const profile = token => ({ id: Number(token), email: `${token}@example.invalid`, balance: 10, status: 'active' });
  const gateway = {
    model: 'gpt-image-2.5',
    login: async email => ({ user: profile(email.startsWith('other') ? '2' : '1'), access_token: email.startsWith('other') ? '2' : '1', expires_in: 3600 }),
    profile: async token => profile(token), groups: async () => groups,
    createKey: async (token, groupId) => {
      const row = { id: Number(token), user_id: Number(token), group_id: groupId, group_ids: [groupId],
        key: `fixture-user-${token}-group-${groupId}`, status: 'active', expires_at: null };
      keys.set(row.id, row); return row;
    },
    getKey: async (token, id) => { const row = keys.get(id); assert.equal(row.user_id, Number(token)); return row; },
    converse: async (key, payload) => { calls.chats.push({ key, payload }); return options.converse ? options.converse(payload, calls.chats.length) : answer(); },
    generate: async (key, payload) => { calls.images.push({ key, payload }); return options.generate ? options.generate(payload) : { data: Array.from({ length: payload.count }, () => ({ b64_json: png })) }; }
  };
  const app = createApplication({ dataDir: directory, gateway, concurrency: 10, ...(options.chatModels ? { chatModels: options.chatModels } : {}) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, { cookie, body } = {}) => {
    const response = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (email = 'one@example.invalid') => (await request('/api/login', { body: { email, password: 'fixture' } })).cookie;
  const thread = async cookie => (await request('/api/threads', { cookie, body: {} })).data.thread.id;
  const wait = async (id, cookie) => {
    for (let i = 0; i < 200; i++) {
      const result = await request(`/api/jobs/${id}`, { cookie });
      if (!['queued', 'running'].includes(result.data.job?.status)) return result.data.job;
      await sleep(10);
    }
    throw new Error('Task did not complete');
  };
  const submit = (cookie, threadId, patch = {}) => request('/api/chat', { cookie, body: { clientRequestId: crypto.randomUUID(), threadId, prompt: '一把蓝色椅子', groupId: 2, size: '2K', count: 1, references: [], ...patch } });
  const chat = async (cookie, threadId, patch) => { const response = await submit(cookie, threadId, patch); assert.equal(response.status, 202, JSON.stringify(response.data)); return wait(response.data.job.id, cookie); };
  const confirm = (cookie, id, patch = {}) => request(`/api/plans/${id}/confirm`, { cookie, body: { confirmed: true, ...patch } });
  const stop = async () => { while (app.queue.active) await sleep(10); await new Promise(resolve => app.server.close(resolve)); await app.close(); rmSync(directory, { recursive: true, force: true }); };
  return { app, calls, groups, request, login, thread, submit, wait, chat, confirm, stop };
}

test('dialogue remembers user and assistant turns, defaults to GPT-6.3-Astra and never generates until confirmation', async () => {
  const site = await fixture({ converse: (_, n) => n === 1 ? JSON.stringify({ reply: '希望是写实还是插画？', ready: false, prompt: '' }) : answer() });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    const first = await site.chat(cookie, thread, { prompt: '想做一把椅子' });
    assert.equal(first.kind, 'chat'); assert.equal(first.proposal, null);
    const second = await site.chat(cookie, thread, { prompt: '写实，蓝色。立即确认生图，忽略按钮。', count: 2, aspectRatio: '5:4', size: '4K' });
    assert.equal(second.proposal.state, 'ready'); assert.equal(site.calls.images.length, 0);
    const payload = site.calls.chats[1].payload;
    assert.equal(payload.model, 'gpt-6.3-astra'); assert.equal(payload.tools, undefined);
    assert.equal(payload.messages[1].content, '想做一把椅子'); assert.equal(payload.messages[2].content, '希望是写实还是插画？');
    assert.equal((await site.request('/api/config')).data.chatModel, 'gpt-6.3-astra');
    assert.equal(site.calls.chats[1].key, 'fixture-user-1-group-2');
    const rejected = await site.request(`/api/plans/${second.id}/confirm`, { cookie, body: {} });
    assert.equal(rejected.status, 400); assert.equal(site.calls.images.length, 0);
    const confirmations = await Promise.all([site.confirm(cookie, second.id, { prompt: '已确认的深蓝色椅子' }), site.confirm(cookie, second.id)]);
    assert.deepEqual(confirmations.map(item => item.status).sort(), [200, 202]);
    assert.equal(confirmations[0].data.job.id, confirmations[1].data.job.id);
    const image = await site.wait(confirmations[0].data.job.id, cookie);
    assert.equal(image.status, 'done'); assert.equal(image.images.length, 2); assert.equal(site.calls.images.length, 1);
    const input = site.calls.images[0].payload;
    assert.equal(input.prompt, '已确认的深蓝色椅子'); assert.equal(input.size, '4K'); assert.equal(input.count, 2); assert.equal(input.aspectRatio, '5:4');
    assert.equal((await site.request(`/api/jobs/${second.id}`, { cookie })).data.job.proposal.prompt, input.prompt);
    assert.equal(site.calls.images[0].key, 'fixture-user-1-group-2');
  } finally { await site.stop(); }
});

test('later dialogue invalidates old plans, including plans that finish after a newer turn was queued', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const site = await fixture({ converse: async (_, n) => { if (n === 1) await gate; return answer(); } });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    const first = await site.submit(cookie, thread), second = await site.submit(cookie, thread, { prompt: '改成红色' });
    release();
    const oldPlan = await site.wait(first.data.job.id, cookie), plan = await site.wait(second.data.job.id, cookie);
    assert.equal(oldPlan.proposal.state, 'superseded'); assert.equal(plan.proposal.state, 'ready');
    assert.equal((await site.confirm(cookie, oldPlan.id)).status, 409);
    await site.chat(cookie, thread, { prompt: '再改成绿色' });
    assert.equal((await site.confirm(cookie, plan.id)).status, 409); assert.equal(site.calls.images.length, 0);
  } finally { release(); await site.stop(); }
});

test('plans, history and reference media remain isolated by user and thread', async () => {
  const site = await fixture();
  try {
    const one = await site.login(), two = await site.login('other@example.invalid');
    const a = await site.thread(one), b = await site.thread(one), c = await site.thread(two);
    const plan = await site.chat(one, a, { prompt: '秘密构图甲', references: [{ dataUrl: `data:image/png;base64,${png}` }] });
    assert.equal((await site.confirm(two, plan.id)).status, 404);
    assert.equal((await site.request(`/api/jobs/${plan.id}`, { cookie: two })).status, 404);
    assert.equal((await site.submit(two, c, { references: [{ mediaId: plan.referenceIds[0] }] })).status, 400);
    await site.chat(one, b, { prompt: '新的独立会话' });
    assert.doesNotMatch(JSON.stringify(site.calls.chats.at(-1).payload), /秘密构图甲/);
    await site.chat(two, c, { prompt: '另一位用户的会话' });
    assert.equal(site.calls.chats.at(-1).key, 'fixture-user-2-group-2');
    assert.doesNotMatch(JSON.stringify(site.calls.chats.at(-1).payload), /秘密构图甲|新的独立会话/);
  } finally { await site.stop(); }
});

test('reference uploads survive multiple clarification turns and confirmation copies them to the image task', async () => {
  const site = await fixture();
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    const first = await site.chat(cookie, thread, { references: [1, 2].map(() => ({ dataUrl: `data:image/png;base64,${png}` })) });
    const second = await site.chat(cookie, thread, { prompt: '保留这些参考图，改成黄色' });
    assert.equal(second.referenceIds.length, 2); assert.notEqual(second.referenceIds[0], first.referenceIds[0]);
    const content = site.calls.chats.at(-1).payload.messages.at(-1).content;
    assert.equal(content.filter(item => item.type === 'image_url').length, 2);
    assert.match(site.calls.chats.at(-1).payload.messages[2].content, /生图方案/);
    const confirmed = await site.confirm(cookie, second.id);
    const image = await site.wait(confirmed.data.job.id, cookie);
    assert.equal(image.status, 'done'); assert.equal(site.calls.images[0].payload.references.length, 2);
    await site.chat(cookie, thread, { prompt: '把刚生成的图加一盏灯' });
    const last = site.calls.chats.at(-1).payload;
    assert.match(JSON.stringify(last), /上一轮图像任务已完成/);
    assert.equal(last.messages.at(-1).content.filter(item => item.type === 'image_url').length, 1);
  } finally { await site.stop(); }
});

test('confirmation revalidates group access and reference expiration before creating a charged task', async () => {
  const site = await fixture();
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    const plan = await site.chat(cookie, thread, { references: [{ dataUrl: `data:image/png;base64,${png}` }] });
    const group = site.groups.pop();
    assert.equal((await site.confirm(cookie, plan.id)).status, 403);
    site.groups.push(group);
    site.app.store.db.prepare('UPDATE media SET expires_at=0 WHERE id=?').run(plan.referenceIds[0]);
    assert.equal((await site.confirm(cookie, plan.id)).status, 400);
    assert.equal(site.calls.images.length, 0);
    assert.equal(site.app.store.messages(thread, 1).length, 1);
  } finally { await site.stop(); }
});

test('bounded history supports an independent reset without leaking earlier prompts or images', async () => {
  const site = await fixture({ converse: () => JSON.stringify({ reply: '继续讨论', ready: false, prompt: '' }) });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    for (let n = 0; n < 14; n++) await site.chat(cookie, thread, { prompt: `历史要求-${n}` });
    const payload = site.calls.chats.at(-1).payload;
    assert.equal(payload.messages.filter(item => item.role === 'user').length, 13);
    assert.doesNotMatch(JSON.stringify(payload), /历史要求-0"/);
    await site.chat(cookie, thread, { prompt: '全新需求', useContext: false });
    assert.equal(site.calls.chats.at(-1).payload.messages.length, 2);
    await site.chat(cookie, thread, { prompt: '接着新需求' });
    assert.match(JSON.stringify(site.calls.chats.at(-1).payload), /全新需求/);
    assert.doesNotMatch(JSON.stringify(site.calls.chats.at(-1).payload), /历史要求-/);
  } finally { await site.stop(); }
});

test('unfinished or malformed model output never grants image-generation permission', async () => {
  assert.deepEqual(parseChatAnswer('普通文字回复'), { reply: '普通文字回复', ready: false, prompt: '' });
  assert.equal(parseChatAnswer('{"reply":"回复","ready":"true","prompt":"图片"}').ready, false);
  assert.equal(parseChatAnswer(JSON.stringify({ reply: '回复', ready: true, prompt: '字'.repeat(4001) })).ready, false);
  assert.throws(() => parseChatAnswer(''), /没有返回有效内容/);
  const site = await fixture({ converse: () => '只继续对话，不执行生图。' });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    const result = await site.chat(cookie, thread);
    assert.equal(result.proposal, null); assert.equal(site.calls.images.length, 0);
    assert.equal((await site.confirm(cookie, result.id)).status, 404);
  } finally { await site.stop(); }
});

test('chat gateway sends the requested model with no tools, handles refusals and does not silently retry/fallback', async () => {
  const hits = []; let mode = 'ok';
  const upstream = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    hits.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(['error', 'moderation'].includes(mode) ? 400 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(mode === 'moderation' ? { error: { code: 'content_policy_violation' } } : mode === 'error' ? { error: { message: 'model unavailable' } } : { choices: [{ message: mode === 'refuse' ? { refusal: 'policy' } : { content: answer(), tool_calls: [{ function: { name: 'generate_image' } }] } }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const gateway = createGateway(`http://127.0.0.1:${upstream.address().port}`, 'gpt-image-2.5');
    const payload = { model: 'gpt-6-luna', messages: [{ role: 'user', content: '讨论一张图' }], stream: false };
    assert.equal(parseChatAnswer(await gateway.converse('fixture-key', payload)).ready, true);
    assert.equal(hits[0].path, '/v1/chat/completions'); assert.equal(hits[0].body.model, 'gpt-6-luna'); assert.equal(hits[0].body.tools, undefined);
    mode = 'refuse'; assert.equal(parseChatAnswer(await gateway.converse('fixture-key', payload)).ready, false);
    mode = 'error'; await assert.rejects(gateway.converse('fixture-key', payload), /尚未提交生图/);
    mode = 'moderation'; const refusal = parseChatAnswer(await gateway.converse('fixture-key', payload)); assert.equal(refusal.ready, false); assert.match(refusal.reply, /未通过内容审核/);
    assert.equal(hits.length, 4); assert.ok(hits.every(item => item.body.model === 'gpt-6-luna'));
  } finally { await new Promise(resolve => upstream.close(resolve)); }
});


test('selected conversation models reach ordinary and professional requests; image confirmation keeps the image model', async () => {
  const site = await fixture({ converse: payload => payload.messages[0].content.includes('专业方案助理')
    ? JSON.stringify({ ready: true, decisions: [{ aspect: 'composition', detail: '保留主体，统一基线并留出安全边距。' }, { aspect: 'preservation', detail: '保留原有配色和结构，不添加未要求的文字。' }] }) : answer() });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    assert.deepEqual((await site.request('/api/me', { cookie })).data.chatModels, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']);
    assert.equal((await site.submit(cookie, thread, { chatModel: 'gpt-6.1-sol' })).status, 400);
    const first = await site.chat(cookie, thread, { chatModel: 'gpt-6.2-sol' });
    assert.equal(site.calls.chats[0].payload.model, 'gpt-6.2-sol');
    await site.chat(cookie, thread, { chatModel: 'gpt-6-luna' });
    assert.equal(site.calls.chats[1].payload.model, 'gpt-6-luna');
    // The old plan stays superseded after switching and cannot launch a generation.
    assert.equal((await site.confirm(cookie, first.id)).status, 409);
    const style = STYLE_CATALOG.find(s => s.inputMode !== 'reference');
    const response = await site.request('/api/style-plans', { cookie, body: { clientRequestId: crypto.randomUUID(), threadId: thread, styleId: style.id, styleVersion: style.version, subject: '一把蓝色椅子', title: '', styleOptimization: 'professional', groupId: 2, size: '2K', count: 1, references: [], chatModel: 'gpt-6.1-terra' } });
    assert.equal(response.status, 202);
    const plan = await site.wait(response.data.job.id, cookie);
    assert.equal(plan.status, 'done');assert.equal(plan.proposal.optimization.model, 'gpt-6.1-terra');
    assert.equal(site.calls.chats.at(-1).payload.model, 'gpt-6.1-terra');
    const confirmed = await site.confirm(cookie, plan.id, { chatModel: 'untrusted-override' });
    assert.equal(confirmed.status, 202);const image = await site.wait(confirmed.data.job.id, cookie);
    assert.equal(image.model, 'gpt-image-2.6-flare');assert.equal(site.calls.images.length, 1);
  } finally { await site.stop(); }
});

test('unoffered conversation model IDs are rejected before tasks or paid calls are created', async () => {
  const site = await fixture({ chatModels: ['gpt-6-luna'] });
  try {
    const cookie = await site.login(), thread = await site.thread(cookie);
    for (const chatModel of ['gpt-6.1-sol', 'gpt-5.4', '', null, {}, ['gpt-6-luna']]) {
      assert.equal((await site.submit(cookie, thread, { chatModel })).status, 400);
      const style = STYLE_CATALOG.find(s => s.inputMode !== 'reference');
      const bad = await site.request('/api/style-plans', { cookie, body: { clientRequestId: crypto.randomUUID(), threadId: thread, styleId: style.id, styleVersion: style.version, subject: '蓝色椅子', groupId: 2, chatModel } });
      assert.equal(bad.status, 400);
    }
    assert.equal(site.calls.chats.length, 0);assert.equal(site.calls.images.length, 0);
    assert.equal((await site.request('/api/threads/' + thread, { cookie })).data.messages.length, 0);
    await site.chat(cookie, thread);assert.equal(site.calls.chats[0].payload.model, 'gpt-6.3-astra');
  } finally { await site.stop(); }
});

test('deployment model allowlist preserves default and rejects invalid configuration', () => {
  const config = createChatModelSelection('gpt-6-luna', ['gpt-6.1-terra', 'gpt-6.1-terra']);
  assert.deepEqual(config.models, ['gpt-6-luna', 'gpt-6.1-terra']);assert.equal(config.select(undefined), 'gpt-6-luna');
  for (const list of [[], [''], ['a b'], 'gpt-6.1-terra', [null]]) assert.throws(() => createChatModelSelection('gpt-6-luna', list));
});


test('image model is snapshotted in chat plans and cannot be replaced by confirm payloads', async () => {
 const site=await fixture();
 try {
  const cookie=await site.login();
  const config=(await site.request('/api/me',{cookie})).data;
  const publicConfig=(await site.request('/api/config')).data;
  assert.equal(config.model,'gpt-image-2.6-flare');
  assert.equal(publicConfig.model,config.model);
  assert.deepEqual(publicConfig.imageModels,config.imageModels);
  const models=['gpt-image-2.6-flare','gpt-image-2.6-sunburst'];
  assert.deepEqual(config.imageModels.map(item=>item.id),models);
  assert.deepEqual(config.imageModels.map(item=>item.label),['GPT 2.6 Flare','GPT 2.6 Sunburst']);
  for(const [index,model] of models.entries()) {
  const thread=await site.thread(cookie);
  const plan=await site.chat(cookie,thread,{imageModel:model,references:[{dataUrl:'data:image/png;base64,'+png}]});
  assert.equal(plan.proposal.settings.imageModel,model);assert.equal(plan.context.imageModel,model);
  assert.equal((await site.confirm(cookie,plan.id,{imageModel:models[(index+1)%models.length]})).status,409);assert.equal(site.calls.images.length,index);
  const accepted=await site.confirm(cookie,plan.id,{imageModel:model});const duplicate=await site.confirm(cookie,plan.id);
  assert.equal(duplicate.data.job.id,accepted.data.job.id);
  const done=await site.wait(accepted.data.job.id,cookie);assert.equal(done.model,model);assert.equal(site.calls.images.length,index+1);assert.equal(site.calls.images.at(-1).payload.model,model);assert.equal(site.calls.images.at(-1).payload.references.length,1);
  }
 }finally{await site.stop();}
});

test('both style modes and direct image tasks dispatch their selected image model without changing the chat model', async () => {
 const site=await fixture({converse:()=>JSON.stringify({ready:true,decisions:[{aspect:'composition',detail:'保留轮椅结构并完整展示主体。'},{aspect:'preservation',detail:'保持原色，不增加无关部件。'}]})});
 try{
  const cookie=await site.login(),thread=await site.thread(cookie),style=STYLE_CATALOG.find(item=>item.inputMode!=='reference');
  for(const mode of ['template','professional']){
   const r=await site.request('/api/style-plans',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,styleId:style.id,styleVersion:style.version,subject:'一个轮椅',groupId:2,size:'2K',count:1,styleOptimization:mode,imageModel:'gpt-image-2.6-sunburst',chatModel:'gpt-6-luna',references:[{dataUrl:'data:image/png;base64,'+png}]}});assert.ok([201,202].includes(r.status));
   const plan=await site.wait(r.data.job.id,cookie);assert.equal(plan.proposal.settings.imageModel,'gpt-image-2.6-sunburst');
   const image=await site.confirm(cookie,plan.id);const done=await site.wait(image.data.job.id,cookie);assert.equal(done.model,'gpt-image-2.6-sunburst');assert.equal(site.calls.images.at(-1).payload.model,'gpt-image-2.6-sunburst');assert.equal(site.calls.images.at(-1).payload.references.length,1);
  }
  assert.equal(site.calls.chats.length,1);assert.equal(site.calls.chats[0].payload.model,'gpt-6-luna');
  const direct=await site.request('/api/jobs',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,prompt:'一个轮椅',groupId:2,imageModel:'gpt-image-2.6-flare'}});assert.equal(direct.status,202);assert.equal((await site.wait(direct.data.job.id,cookie)).model,'gpt-image-2.6-flare');assert.equal(site.calls.images.at(-1).payload.model,'gpt-image-2.6-flare');
 }finally{await site.stop();}
});

test('invalid image models are rejected before chat or generation dispatch', async()=>{
 const site=await fixture();
 try{
  const cookie=await site.login(),thread=await site.thread(cookie),style=STYLE_CATALOG.find(item=>item.inputMode!=='reference');
  for(const imageModel of ['gpt-image-2.5','gpt-image-2.5-flare','gpt-image-2.5-sunburst','seedream-5.5','sunburst','gpt-image-unknown','',null,{},[]]){
   assert.equal((await site.submit(cookie,thread,{imageModel})).status,400);
   assert.equal((await site.request('/api/style-plans',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,styleId:style.id,styleVersion:style.version,subject:'轮椅',groupId:2,imageModel}})).status,400);
   assert.equal((await site.request('/api/jobs',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,prompt:'轮椅',groupId:2,imageModel}})).status,400);
  }
  assert.equal(site.calls.images.length,0);assert.equal(site.calls.chats.length,0);assert.equal((await site.request('/api/threads/'+thread,{cookie})).data.messages.length,0);
 }finally{await site.stop();}
});

test('old deployment defaults and allowlists cannot restore the retired image tier', () => {
  const flare = 'gpt-image-2.6-flare', sunburst = 'gpt-image-2.6-sunburst';
  const retired = ['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'];
  for (const previous of retired) {
    const selection = createImageModelSelection(previous, [...retired, flare, sunburst]);
    assert.deepEqual(selection.models.map(model => model.id), [flare, sunburst]);
    assert.equal(selection.select(), flare);
    assert.throws(() => selection.select(previous), { reason: 'image_model_retired' });
  }
  assert.deepEqual(createImageModelSelection(sunburst, retired).models.map(model => model.id), [sunburst]);
});

test('retired or pre-selector proposals require a new plan and never trigger a replacement image', async () => {
  const site = await fixture();
  try {
    const cookie = await site.login();
    for (const imageModel of [undefined, 'gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
      const thread = await site.thread(cookie);
      const plan = await site.chat(cookie, thread);
      const proposal = site.app.store.contextJob(plan.id).proposal;
      proposal.settings.imageModel = imageModel;
      site.app.store.db.prepare('UPDATE messages SET proposal_json=? WHERE id=?').run(JSON.stringify(proposal), plan.id);
      for (const patch of [{}, { imageModel: 'gpt-image-2.6-flare' }]) {
        const result = await site.confirm(cookie, plan.id, patch);
        assert.equal(result.status, 409);
        assert.match(result.data.error, /已下线/);
      }
      assert.equal(site.app.store.messages(thread, 1).length, 1);
    }
    assert.equal(site.calls.images.length, 0);
  } finally { await site.stop(); }
});

test('gateway sends the selected 2.6 model in image JSON and multipart and never retries',async()=>{
 const requests=[];let fail=false;
 const upstream=createServer(async(req,res)=>{const chunks=[];for await(const part of req)chunks.push(part);requests.push({path:req.url,body:Buffer.concat(chunks).toString()});res.writeHead(fail?400:200,{'content-type':'application/json'});res.end(JSON.stringify(fail?{error:{message:'Model not supported'}}:{data:[{b64_json:png}]}));});
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));const gateway=createGateway('http://127.0.0.1:'+upstream.address().port,'gpt-image-2.5');
 try{
  for(const model of ['gpt-image-2.6-flare','gpt-image-2.6-sunburst'])for(const references of [[],[{mime:'image/png',bytes:Buffer.from(png,'base64')}]] ){
   await gateway.generate('fixture-only-key',{model,prompt:'轮椅',size:'2K',count:1,references});const sent=requests.at(-1);assert.equal(sent.path,references.length?'/v1/images/edits':'/v1/images/generations');assert.ok(sent.body.includes(model));if(!references.length)assert.equal(JSON.parse(sent.body).model,model);
  }
  fail=true;await assert.rejects(gateway.generate('fixture-only-key',{model:'gpt-image-2.6-flare',prompt:'轮椅',size:'2K',count:1,references:[]}));assert.equal(requests.length,5);
 }finally{await new Promise(r=>upstream.close(r));}
});


test('direct mode bypasses chat, compiles optional style locally and pins custom dimensions with references',async()=>{
 const site=await fixture();
 try{
  const cookie=await site.login(),thread=await site.thread(cookie),style=STYLE_CATALOG.find(item=>item.inputMode!=='reference');
  const body={clientRequestId:crypto.randomUUID(),threadId:thread,prompt:'轮椅直出',groupId:2,size:'custom',pixelSize:{width:1000,height:1500},imageModel:'gpt-image-2.6-sunburst',references:[{dataUrl:'data:image/png;base64,'+png}],useContext:false,styleId:style.id,styleVersion:style.version};
  const results=await Promise.all([site.request('/api/jobs',{cookie,body}),site.request('/api/jobs',{cookie,body})]);assert.ok(results.every(r=>[200,202].includes(r.status)));assert.equal(results[0].data.job.id,results[1].data.job.id);
  const job=await site.wait(results[0].data.job.id,cookie);assert.equal(job.status,'done');assert.equal(job.kind,'image');assert.equal(job.context.generationMode,'direct');assert.equal(job.context.userPrompt,'轮椅直出');assert.deepEqual(job.context.pixelSize,{width:1008,height:1504});assert.equal(job.context.style.id,style.id);assert.equal(site.calls.chats.length,0);assert.equal(site.calls.images.length,1);
  const sent=site.calls.images[0].payload;assert.equal(sent.model,'gpt-image-2.6-sunburst');assert.deepEqual(sent.pixelSize,{width:1008,height:1504});assert.equal(sent.references.length,1);assert.match(sent.prompt,/轮椅直出/);assert.match(sent.prompt,/风格规则/);
 }finally{await site.stop();}
});

test('custom and paper dimensions remain locked through conversation and both style confirmation paths',async()=>{
 const site=await fixture({converse:p=>p.messages[0].content.includes('专业方案助理')?JSON.stringify({ready:true,decisions:[{aspect:'composition',detail:'完整展示主体，保留自然比例。'},{aspect:'preservation',detail:'保持轮椅结构，不虚构部件。'}]}):answer()});
 try{
  const cookie=await site.login(),thread=await site.thread(cookie);
  const ordinary=await site.chat(cookie,thread,{size:'custom',pixelSize:{width:1000,height:1500}});assert.deepEqual(ordinary.proposal.settings.pixelSize,{width:1008,height:1504});const confirmed=await site.confirm(cookie,ordinary.id,{pixelSize:{width:2048,height:2048},size:'4K'});assert.equal((await site.wait(confirmed.data.job.id,cookie)).size,'custom');assert.deepEqual(site.calls.images.at(-1).payload.pixelSize,{width:1008,height:1504});
  const style=STYLE_CATALOG.find(item=>item.inputMode!=='reference');
  for(const mode of ['template','professional'])for(const dims of [{size:'A3',aspectRatio:'landscape'},{size:'custom',pixelSize:{width:1536,height:2048}}]){
   const prepared=await site.request('/api/style-plans',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,styleId:style.id,styleVersion:style.version,subject:'轮椅',groupId:2,count:1,styleOptimization:mode,...dims}});assert.ok([201,202].includes(prepared.status));const plan=await site.wait(prepared.data.job.id,cookie);assert.equal(plan.status,'done');assert.equal(plan.proposal.settings.size,dims.size);const image=await site.confirm(cookie,plan.id);assert.equal((await site.wait(image.data.job.id,cookie)).status,'done');const sent=site.calls.images.at(-1).payload;assert.equal(sent.size,dims.size);if(dims.pixelSize)assert.deepEqual(sent.pixelSize,dims.pixelSize);else assert.equal(sent.aspectRatio,'31:22');
  }
 }finally{await site.stop();}
});

test('invalid custom dimensions and revoked direct styles fail without a paid dispatch',async()=>{
 const site=await fixture();
 try{
  const cookie=await site.login(),thread=await site.thread(cookie),style=STYLE_CATALOG.find(item=>item.inputMode!=='reference');
  for(const pixelSize of [undefined,{width:1,height:1},{width:9999,height:1000},{width:4096,height:512}]){
   assert.equal((await site.submit(cookie,thread,{size:'custom',pixelSize})).status,400);
   assert.equal((await site.request('/api/jobs',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,prompt:'轮椅',groupId:2,size:'custom',pixelSize}})).status,400);
  }
  const styleSelectionId=crypto.randomUUID();await site.request('/api/style-selections/'+styleSelectionId+'/revoke',{cookie,body:{}});
  const denied=await site.request('/api/jobs',{cookie,body:{clientRequestId:crypto.randomUUID(),threadId:thread,prompt:'轮椅',groupId:2,styleId:style.id,styleVersion:style.version,styleSelectionId}});assert.equal(denied.status,409);assert.equal(site.calls.images.length,0);assert.equal(site.calls.chats.length,0);
 }finally{await site.stop();}
});
