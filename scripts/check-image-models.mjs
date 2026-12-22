import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright';
import { fixture } from '../tests/helpers/transparency.mjs';

const out=resolve('data/model-selection-ui');mkdirSync(out,{recursive:true});
let close, maintenance = false;
const f=await fixture({after:fn=>{close=fn;}},false,undefined,p=>maintenance && p.model==='gpt-image-2.6-sunburst'?{status:503,body:{error:{code:'channel_maintenance',message:'Channel under maintenance. sk-private-diagnostic'}}}:null);
const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1000}});
await context.addCookies([{name:'studio_sid',value:f.cookie.split('=')[1],url:f.base}]);
const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
const choose=async label=>{await page.locator('.composer .image-model-select .picker-trigger').click();await page.getByRole('option',{name:label,exact:true}).click();};
try {
 await page.goto(f.base,{waitUntil:'networkidle'});
 assert.equal(await page.locator('.composer-mode-hint, .composer-bottom, .creation-shortcuts small, .composer-style-hint').count(),0);
 await page.locator('.composer .image-model-select').getByText('GPT 2.6 Sunburst',{exact:true}).waitFor();
 await page.locator('.composer .image-model-select .picker-trigger').click();
 for(const label of ['GPT 2.6 Flare','GPT 2.6 Sunburst']) await page.getByRole('option',{name:label,exact:true}).waitFor();
 assert.equal(await page.getByRole('option').count(),2);
 await page.screenshot({animations:'disabled',path:join(out,'01-two-models-desktop.png')});await page.keyboard.press('Escape');
 const input=page.getByRole('textbox',{name:'画面描述',exact:true});
 await page.getByRole('button',{name:'直出模式',exact:true}).click();
 for(const [index,[label,id]] of [['GPT 2.6 Sunburst','gpt-image-2.6-sunburst'],['GPT 2.6 Flare','gpt-image-2.6-flare']].entries()) {
  await choose(label);await input.fill('测试椅子 '+index);await page.getByRole('button',{name:'直接生成图片',exact:true}).click();
  await page.waitForFunction(n=>document.querySelectorAll('.image-open img').length===n,index+1);
  assert.equal(f.calls.at(-1).payload.model,id);
 }
 await choose('GPT 2.6 Flare');await page.reload({waitUntil:'networkidle'});
 await page.locator('.composer .image-model-select').getByText('GPT 2.6 Flare',{exact:true}).waitFor();
 await page.getByRole('button',{name:'会话模式',exact:true}).click();
 const chatPicker=page.locator('.composer .chat-model-select .picker-trigger');
 const chatLabels=['GPT 6 Luna','GPT 6.1 Terra','GPT 6.2 Sol','GPT 6.3 Astra'];
 assert.equal(await chatPicker.innerText(),'GPT 6.3 Astra');
 await chatPicker.click();
 assert.deepEqual(await page.getByRole('option').allTextContents(),chatLabels);
 await page.screenshot({animations:'disabled',path:join(out,'chat-desktop.png')});
 await page.getByRole('option',{name:'GPT 6.1 Terra',exact:true}).click();
 await page.reload({waitUntil:'networkidle'});
 assert.equal(await chatPicker.innerText(),'GPT 6.1 Terra');
 await page.setViewportSize({width:390,height:844});
 await chatPicker.click();
 assert.deepEqual(await page.getByRole('option').allTextContents(),chatLabels);
 await page.screenshot({animations:'disabled',path:join(out,'chat-mobile.png')});
 await page.getByRole('option',{name:'GPT 6.2 Sol',exact:true}).click();
 assert.equal(await chatPicker.innerText(),'GPT 6.2 Sol');
 await page.setViewportSize({width:1440,height:1000});
 await input.fill('蓝色椅子，请保留轮廓。');await page.getByRole('button',{name:'发送对话',exact:true}).click();
 const confirm=page.getByRole('button',{name:'确认生成',exact:true});await confirm.waitFor();
 await page.locator('.confirmation-request .turn-settings').filter({hasText:'GPT 2.6 Flare'}).waitFor();
 await choose('GPT 2.6 Sunburst');await confirm.click();await page.waitForFunction(()=>document.querySelectorAll('.image-open img').length===3);
 assert.equal(f.calls.at(-1).payload.model,'gpt-image-2.6-flare');
 maintenance = true;
 await page.getByRole('button',{name:'直出模式',exact:true}).click();await choose('GPT 2.6 Sunburst');await input.fill('一把椅子');await page.getByRole('button',{name:'直接生成图片',exact:true}).click();
 await page.getByText(/所选模型的上游渠道正在维护/).waitFor();
 await page.screenshot({animations:'disabled',path:join(out,'02-channel-maintenance.png')});
 assert.equal(f.calls.length,4);assert.equal(f.calls.at(-1).payload.model,'gpt-image-2.6-sunburst');
 assert(!JSON.stringify(f.calls.map(c=>c.payload)).includes('response_format'));assert(!(await page.locator('body').innerText()).includes('sk-private'));
 await page.setViewportSize({width:390,height:844});await page.locator('.composer .image-model-select .picker-trigger').click();
 await page.getByRole('option',{name:'GPT 2.6 Flare',exact:true}).waitFor();
 assert.deepEqual(await page.getByRole('option').allTextContents(),['GPT 2.6 Flare','GPT 2.6 Sunburst']);
 await page.screenshot({animations:'disabled',path:join(out,'03-two-models-mobile.png')});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);
 await page.evaluate(() => {
  const active = sessionStorage.getItem('studio-active-thread:1');
  const key = 'studio-active-thread:1:style:' + active;
  const draft = JSON.parse(sessionStorage.getItem(key));
  sessionStorage.setItem(key, JSON.stringify({...draft, imageModel:'gpt-image-2.5'}));
 });
 await page.reload({waitUntil:'networkidle'});
 await page.locator('.composer .image-model-select').getByText('GPT 2.6 Flare',{exact:true}).waitFor();
 assert.equal(f.calls.length,4);
 writeFileSync(join(out,'report.json'),JSON.stringify({pass:true,models:2,chatModel:'gpt-6.2-sol',upstreamCalls:f.calls.map(c=>({path:c.path,model:c.payload.model})),maintenanceDisplayed:true,confirmationModelLocked:true,errors,paidRequests:0},null,2));
 console.log('Model selection, persistence, confirmation locking, maintenance message, mobile layout: passed; paid requests: 0');
} catch(error) {await page.screenshot({animations:'disabled',path:join(out,'failure.png')});throw error;}
finally {await browser.close();await close();}
