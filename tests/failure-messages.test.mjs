import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { classifyFailure, classifyConnectionFailure, createGateway } from '../server/gateway.mjs';

test('observed upstream failures provide distinct reasons and recovery without leaking raw detail', () => {
  for (const [status, detail, expected, reason, uncertain] of [
    [400, "Unknown parameter: 'tools[0].n'.", /不支持一次生成多张.*1 张/, 'batch_unsupported', false],
    [502, 'Upstream did not execute image generation', /未执行生图.*未立即|未执行生图.*请勿立即/, 'upstream_no_generation', true],
    [502, 'Upstream service temporarily unavailable', /上游生图服务暂时不可用.*502/, 'upstream_unavailable', true],
    [429, 'The usage limit has been reached', /上游生图服务的可用额度/, 'upstream_quota', false],
    [429, 'insufficient_quota', /上游生图服务的可用额度/, 'upstream_quota', false],
    [429, 'Too many requests', /触发限流.*稍后再试/, 'rate_limited', false],
    [504, 'Gateway timeout', /等待上游生图响应超时.*请勿立即/, 'upstream_timeout', true],
    [401, 'Expired credential', /生图 Key 验证失败.*检查生图连接.*删除或停用/, 'studio_key_rejected', false],
    [403, 'Access denied', /访问权限.*更换可用分组/, 'access_denied', false]
  ]) {
    const failure = classifyFailure(status, { error: { message: `${detail} sk-private-fixture-do-not-display` } });
    assert.match(failure.message, expected);
    assert.equal(failure.reason, reason);
    assert.equal(failure.uncertain, uncertain);
    if (status === 401) { assert.equal(failure.status, 409); assert.doesNotMatch(failure.message, /重新登录/); }
    assert.match(failure.message, /panrui12/);
    assert.doesNotMatch(failure.message, /sk-private|不会扣费|已退款/);
    if (reason === 'upstream_quota') assert.doesNotMatch(failure.message, /余额不足|充值/);
  }
  assert.notEqual(classifyFailure(400, { error: { message: "Unknown parameter: 'quality'." } }).reason, 'batch_unsupported');
});

test('network failures distinguish waiting, interrupted result transfer, and disconnection', () => {
  for (const [code, expected, status] of [
    ['UND_ERR_HEADERS_TIMEOUT', /等待上游生图响应超时/, 504],
    ['UND_ERR_BODY_TIMEOUT', /接收上游生图结果超时/, 504],
    ['ECONNRESET', /连接中断/, 502]
  ]) {
    const failure = classifyConnectionFailure(new TypeError('private transport detail', { cause: { code } }));
    assert.match(failure.message, expected);
    assert.equal(failure.networkCode, code);
    assert.equal(failure.status, status);
    assert.equal(failure.uncertain, true);
    assert.match(failure.message, /请勿立即重复提交.*panrui12/);
    assert.doesNotMatch(failure.message, /private transport/);
  }
});

test('key lookup uses the native account endpoint and distinguishes deletion from login and service failures', async () => {
  let status = 200;
  const requests = [];
  const row = { id: 41, user_id: 7, group_id: 12, group_ids: [12], key: 'fixture-read-only-personal-key', status: 'active', expires_at: null };
  const upstream = createServer((req, res) => {
    requests.push({ path: req.url, method: req.method, authorization: req.headers.authorization });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status === 200 ? { code: 0, data: row } : { message: 'private fixture diagnostic' }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const gateway = createGateway('http://127.0.0.1:' + upstream.address().port, 'gpt-image-2.5');
    assert.deepEqual(await gateway.getKey('fixture-account-access', 41), row);
    for (const [httpStatus, reason] of [[404, 'key_not_found'], [401, 'authentication_expired'], [503, 'account_unavailable']]) {
      status = httpStatus;
      await assert.rejects(gateway.getKey('fixture-account-access', 41), error =>
        error.reason === reason && !error.message.includes('private fixture'));
    }
    assert.equal(requests.length, 4);
    assert.ok(requests.every(request => request.path === '/api/v1/keys/41' && request.method === 'GET'
      && request.authorization === 'Bearer fixture-account-access'));
  } finally { await new Promise(resolve => upstream.close(resolve)); }
});

test('invalid successful responses remain uncertain and HTML service errors retain their HTTP cause', async () => {
  let status = 200;
  const server = createServer((_req, res) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end('<html>private upstream response</html>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const gateway = createGateway(`http://127.0.0.1:${server.address().port}`, 'gpt-image-2.5');
    const input = { prompt: 'fixture', size: '2K', count: 1, references: [] };
    await assert.rejects(gateway.generate('fixture-key', input), error => error.reason === 'invalid_response' && error.uncertain && !error.message.includes('private upstream'));
    status = 503;
    await assert.rejects(gateway.generate('fixture-key', input), error => error.reason === 'upstream_unavailable' && error.message.includes('503') && error.uncertain);
  } finally { await new Promise(resolve => server.close(resolve)); }
});


test('known unsupported image parameters explain interface incompatibility without disclosing raw errors',()=>{
 for(const body of [{error:{message:"Unknown parameter: 'response_format'. sk-private-fixture-do-not-display"}},{error:"Unknown parameter: 'response_format'."},{message:"Unsupported parameter: 'quality'."}]){
  const failure=classifyFailure(400,body);assert.equal(failure.reason,'parameter_unsupported');assert.equal(failure.uncertain,false);assert.match(failure.message,/接口兼容问题/);assert.doesNotMatch(failure.message,/内容审核|调整提示词|sk-private|不会扣费|已退款/);
 }
 assert.equal(classifyFailure(400,{error:{message:"Unknown parameter: 'tools[0].n'."}}).reason,'batch_unsupported');
});

test('Both 2.6 models omit response_format on JSON and multipart while legacy model requests retain it',async()=>{
 const requests=[];const upstream=createServer(async(req,res)=>{const parts=[];for await(const p of req)parts.push(p);const text=Buffer.concat(parts).toString(),multipart=String(req.headers['content-type']).includes('multipart'),model=multipart?/name="model"\r\n\r\n([^\r]+)/.exec(text)?.[1]:JSON.parse(text).model;const hasFormat=multipart?text.includes('name="response_format"'):Object.hasOwn(JSON.parse(text),'response_format');requests.push({path:req.url,model,hasFormat});const rejected=model.endsWith('-flare')||model.endsWith('-sunburst')?hasFormat:false;res.writeHead(rejected?400:200,{'content-type':'application/json'}).end(JSON.stringify(rejected?{error:{message:"Unknown parameter: 'response_format'."}}:{data:[{b64_json:'fixture-image'}]}));});await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 try{
  const gateway=createGateway('http://127.0.0.1:'+upstream.address().port,'gpt-image-2.5');
  for (const model of ['gpt-image-2.5','gpt-image-2.5-flare','gpt-image-2.5-sunburst']) {
    await assert.rejects(gateway.generate('fixture-only-key',{model,references:[]}), {reason:'image_model_retired'});
  }
  assert.equal(requests.length,0);
  for(const model of ['gpt-image-2.6-flare','gpt-image-2.6-sunburst','legacy-image'])for(const references of [[],[{mime:'image/png',bytes:Buffer.from('fixture')}]]){
   const result=await gateway.generate('fixture-only-key',{model,prompt:'test',size:'2K',count:1,references});assert.equal(result.data.length,1);const last=requests.at(-1);assert.equal(last.model,model);assert.equal(last.path,references.length?'/v1/images/edits':'/v1/images/generations');assert.equal(last.hasFormat,model==='legacy-image');
  }
  assert.equal(requests.length,6);
 }finally{await new Promise(r=>upstream.close(r));}
});

test('explicit channel maintenance and unavailable routes have distinct safe recovery messages',()=>{
 for(const [status,body,reason] of [
  [400,{error:{message:'Model channel is under maintenance. sk-private-fixture'}},'channel_maintenance'],
  [503,{error:{code:'channel_maintenance',message:'Internal diagnostic'}},'channel_maintenance'],
  [403,{message:'当前模型渠道维护中'},'channel_maintenance'],
  [400,{msg:'渠道维护，请稍后再试'},'channel_maintenance'],
  [503,{error:{type:'maintenance_mode'}},'channel_maintenance'],
  [503,{error:{message:'No available channels for this model'}},'channel_unavailable'],
  [400,{error:{code:'no_available_channel'}},'channel_unavailable'],
  [503,{message:'当前模型暂无可用渠道'},'channel_unavailable']
 ]) {
  const failure=classifyFailure(status,body);
  assert.equal(failure.reason,reason);assert.equal(failure.status,503);assert.equal(failure.uncertain,status>=500);
  assert.match(failure.message,reason==='channel_maintenance'?/上游渠道正在维护/:/没有可用的上游渠道/);
  assert.match(failure.message,/手动切换其他生图模型/);assert.doesNotMatch(failure.message,/sk-private|Internal diagnostic|调整提示词|不会扣费|已退款/);
 }
 for(const [status,body] of [[503,{message:'Service unavailable'}],[400,{error:{message:'Request rejected'}}],[429,{message:'Rate limit reached'}]]) {
  assert.doesNotMatch(classifyFailure(status,body).message,/正在维护|没有可用的上游渠道/);
 }
});
