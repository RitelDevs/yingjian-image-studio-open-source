import { DEFAULT_CHAT_MODEL } from '../shared/chat-models.mjs';
import { createImageModelSelection } from './image-models.mjs';
import { DEFAULT_IMAGE_MODEL, SEEDREAM_MODEL } from '../shared/image-models.mjs';
import { createChatModelSelection } from './chat-models.mjs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBilling } from './billing.mjs';
import { createStore } from './store.mjs';
import { validateSeedreamRequest, createGateway, GatewayError, sniffMime } from './gateway.mjs';
import { createQueue } from './queue.mjs';
import { createKeyProvider } from './editor/keys.mjs';
import { createEditorService } from './editor/service.mjs';
import { createSSO } from './sso.mjs';
import { loadSub2apiAccountRuntime } from './sub2api-account-runtime.mjs';
import { SUB2API_STUDIO_ORIGINS, createDualOriginSub2apiAccount } from './sub2api-account.mjs';
import { VERSION } from '../shared/version.mjs';
import { resolveImageGeometry } from '../shared/image-geometry.mjs';
import { compileStyleRecipe, StyleRecipeError } from './style-recipes.mjs';
import { createStyleOptimizationSnapshot } from './style-optimizer.mjs';
import { normalizeStyleOptimization } from '../shared/style-optimization.mjs';
import { normalizeImageBackground, resolveImageBackground } from '../shared/image-background.mjs';
import { createReferenceLibrary } from './reference-library.mjs';

const APP_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CONTACT = '请联系管理员微信 panrui12。';
function imageBackground(value) {
  try { return normalizeImageBackground(value); }
  catch (error) { throw new GatewayError(error.message, 400); }
}

function send(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': body.length, ...headers });
  res.end(body);
}
async function parseJson(req, maxBytes = 48 * 1024 * 1024) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new GatewayError('请求格式无效。', 415);
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new GatewayError('上传内容超过 ' + Math.floor(maxBytes / 1024 / 1024) + ' MB。', 413);
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new GatewayError('请求内容无法读取。', 400); }
}
function sid(req, name = 'studio_sid') {
  return String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}
function groupList(response) {
  const list = Array.isArray(response) ? response : response?.groups || response?.items || response?.data || [];
  return Array.isArray(list) ? list.filter((item) => item?.platform === 'openai' && item.status !== 'inactive' && item.allow_image_generation !== false)
    .map((item) => ({ id: Number(item.id), name: item.name, rateMultiplier: Number(item.rate_multiplier ?? 1) }))
    .filter((item) => Number.isSafeInteger(item.id) && item.id > 0) : [];
}
function decodeUpload(value) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value || '');
  if (!match) throw new GatewayError('只支持 PNG、JPEG、WebP 参考图。', 400);
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 8 * 1024 * 1024 || bytes.length < 8 || sniffMime(bytes) !== match[1]) {
    throw new GatewayError('参考图无效或超过 8 MB。', 400);
  }
  return { mime: match[1], bytes };
}

export function createApplication(options = {}) {
  let account = options.sub2apiAccount ?? null;
  try {
    if (options.legacySub2apiAccount) account = createDualOriginSub2apiAccount(account, options.legacySub2apiAccount);
    return buildApplication(options, account);
  } catch (error) {
    for (const item of new Set([options.sub2apiAccount, options.legacySub2apiAccount])) { try { item?.close(); } catch {} }
    throw error;
  }
}

function buildApplication(options, sub2apiAccount) {
  const dataDir = options.dataDir || process.env.DATA_DIR || join(APP_ROOT, 'data');
  const demo = options.demo ?? (process.env.DEMO_MODE === '1' || process.argv.includes('--demo'));
  const integration = options.integration || null;
  if (integration && (demo || !Number.isSafeInteger(integration.maxJobs) || integration.maxJobs < 1)) throw new Error('Invalid integration configuration');
  const cookieName = options.cookieName || (integration ? 'studio_integration_sid' : 'studio_sid');
  if (sub2apiAccount && (demo || integration || options.ssoEnabled || !SUB2API_STUDIO_ORIGINS.includes(sub2apiAccount.origin) ||
      ['handle', 'authenticate', 'authorizeSession', 'logout', 'close'].some(key => typeof sub2apiAccount[key] !== 'function'))) throw new Error('Invalid mixed Sub2API account configuration');
  const gateway = options.gateway || createGateway(process.env.GATEWAY_BASE_URL || 'http://127.0.0.1:8080', process.env.IMAGE_MODEL || DEFAULT_IMAGE_MODEL, demo);
  const chatModel = options.chatModel || process.env.CHAT_MODEL || DEFAULT_CHAT_MODEL;
  const chatSelection = createChatModelSelection(chatModel, options.chatModels ?? (process.env.CHAT_MODELS ? process.env.CHAT_MODELS.split(',').map(value => value.trim()).filter(Boolean) : undefined));
  const chatModels = chatSelection.models;
  const imageSelection = createImageModelSelection(gateway.model, options.imageModels ?? (process.env.IMAGE_MODELS ? process.env.IMAGE_MODELS.split(',').map(value => value.trim()).filter(Boolean) : undefined),
    options.seedreamGroupId ?? process.env.SEEDREAM_GROUP_ID);
  const imageModels = imageSelection.models;
  const publicOrigin = options.publicOrigin ?? process.env.PUBLIC_ORIGIN ?? sub2apiAccount?.origin ?? '';
  const configuredOrigins = options.publicOrigins ?? (process.env.PUBLIC_ORIGINS ? process.env.PUBLIC_ORIGINS.split(',').map(value => value.trim()).filter(Boolean) : sub2apiAccount ? (sub2apiAccount.origins ?? [sub2apiAccount.origin]) : null);
  const publicOrigins = [...new Set(configuredOrigins || (publicOrigin ? [publicOrigin] : []))];
  for (const origin of configuredOrigins || []) { const url = new URL(origin); if (url.protocol !== 'https:' || url.origin !== origin) throw new Error('PUBLIC_ORIGINS requires canonical HTTPS origins.'); }
  if (publicOrigin && !publicOrigins.includes(publicOrigin)) throw new Error('PUBLIC_ORIGIN must be in PUBLIC_ORIGINS.');
  const accountOrigins = sub2apiAccount?.origins ?? (sub2apiAccount ? [sub2apiAccount.origin] : []);
  if (sub2apiAccount && (publicOrigin !== sub2apiAccount.origin || publicOrigins.length !== accountOrigins.length ||
      publicOrigins.some(origin => !accountOrigins.includes(origin)))) throw new Error('Central account mode requires the exact configured consumer origins');
  const referenceRoot = options.referenceLibraryRoot ?? process.env.REFERENCE_LIBRARY_ROOT;
  const referenceLibrary = options.referenceLibrary ?? (referenceRoot ? createReferenceLibrary(resolve(referenceRoot)) : null);
  const store = createStore(dataDir);
  function requestPublicOrigin(req) {
    if (!configuredOrigins) return publicOrigin || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    const origin = publicOrigins.find(value => new URL(value).host === req.headers.host);
    if (!origin) throw new GatewayError('当前网站域名未配置。', 403);
    return origin;
  }
  const billing = createBilling({ store, gateway, requestPublicOrigin, parseJson, send, disabled: demo || integration });
  const sso = sub2apiAccount ? { sourcesFor: () => [], handle: async () => false } : createSSO({ enabled: !demo && !integration && (options.ssoEnabled ?? process.env.SSO_ENABLED === '1'), publicOrigin, publicOrigins, requestPublicOrigin, store, gateway, sources: options.ssoSources ?? (process.env.SSO_SOURCES ? JSON.parse(process.env.SSO_SOURCES) : undefined) });
  const authorizeSession = sub2apiAccount ? (hash, userId) => sub2apiAccount.authorizeSession(store, hash, userId) : undefined;
  const ensureKey = createKeyProvider(store, gateway, { authorizeSession });
  const queue = createQueue(store, gateway, Math.max(1, Math.min(10, Math.floor(Number(options.concurrency ?? process.env.JOB_CONCURRENCY) || 2))), ensureKey, {
    authorizeSession,
    async checkImageGroup(session, groupId, model) {
      if (model !== SEEDREAM_MODEL) return;
      const groups = groupList(await gateway.groups(session.accessToken, session.context));
      if (!imageSelection.isDedicated(groupId) || !groups.some(group => group.id === groupId)) {
        throw new GatewayError('当前账号已无法使用 Seedream 分组，任务未提交。', 403, false, 'seedream_group_unavailable');
      }
    }
  });
  const editor = createEditorService({ store, gateway, queue, ensureKey, chatModel, groupList: response => groupList(response).filter(group => !imageSelection.isDedicated(group.id)), authorizeSession });
  const cleanupTimer = setInterval(() => { store.cleanup(); editor.cleanup(); }, 60 * 60_000);
  cleanupTimer.unref();
  store.cleanup();
  editor.cleanup();

  function cookie(token) {
    return `${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${publicOrigin.startsWith('https:') ? '; Secure' : ''}`;
  }
  function checkTestAccount(user) {
    if (integration && user?.role !== 'admin') throw new GatewayError('这个入口仅供管理员账号联调，请使用管理员账号登录。', 403);
  }
  async function authenticated(req) {
    if (sub2apiAccount) return sub2apiAccount.authenticate(store, req);
    const row = store.session(sid(req, cookieName));
    if (!row) throw new GatewayError('请先登录。', 401);
    if (row.access_expires < Date.now() + 60_000 && row.refreshToken) {
      try {
        const refreshed = await gateway.refresh(row.refreshToken);
        store.updateSession(row, {
          accessToken: refreshed.access_token, refreshToken: refreshed.refresh_token || row.refreshToken,
          accessExpires: Date.now() + (Number(refreshed.expires_in) || 900) * 1000
        });
      } catch { throw new GatewayError('登录已失效，请重新登录。', 401); }
    }
    if (row.access_expires <= Date.now()) throw new GatewayError('中转登录已过期，请重新连接中转账号。', 401);
    if (row.validated_at < Date.now() - 5 * 60_000) {
      const user = await gateway.profile(row.accessToken);
      if (!user || user.id !== row.user_id || user.status === 'disabled') throw new GatewayError('账号不可用。', 403);
      checkTestAccount(user);
      store.updateSession(row, { user });
    }
    return row;
  }
  function checkOrigin(req) {
    if (!['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (!origin) return;
    const expected = requestPublicOrigin(req);
    if (origin !== expected) throw new GatewayError('请求来源不匹配。', 403);
  }
  async function api(req, res, path) {
    if (path === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, version: VERSION, ...(options.previewId ? { previewId: options.previewId } : {}), queue: { active: queue.active, waiting: queue.waiting, limit: queue.limit } });
    if (path === '/api/config' && req.method === 'GET') return send(res, 200, { demo, version: VERSION, model: imageSelection.defaultModel, imageModels, chatModel, chatModels, integration, features: { styleOptimization: true, ...(referenceLibrary ? { referenceLibrary:true } : {}) }, ssoSources: sso.sourcesFor(requestPublicOrigin(req)), ...(sub2apiAccount ? { accountMode: 'sub2api', accountOrigin: sub2apiAccount.issuer } : {}) });
    if (sub2apiAccount && /^\/api\/(?:login(?:[/-]|$)|demo-login$|sso(?:[/-]|$))/.test(path)) throw new GatewayError('请使用账号中心登录。', 404);
    if (path === '/api/login-config' && req.method === 'GET') { requestPublicOrigin(req); return send(res, 200, await gateway.loginConfig()); }
    if (await sso.handle(req, res, path, { send, parseJson, sessionCookie: cookie })) return;
    checkOrigin(req);
    if (path === '/api/login' && req.method === 'POST') {
      const input = await parseJson(req);
      const email = String(input.email || '').trim();
      if (!email || typeof input.password !== 'string' || !input.password) throw new GatewayError('请输入邮箱和密码。', 400);
      const turnstileToken = input.turnstileToken ?? '';
      if (typeof turnstileToken !== 'string' || turnstileToken.length > 2048) throw new GatewayError('人机验证凭证无效，请重新验证。', 400);
      const auth = await gateway.login(email, input.password, turnstileToken);
      if (auth?.requires_2fa) return send(res, 200, { requires2FA: true, tempToken: auth.temp_token });
      if (!auth?.access_token || !Number.isSafeInteger(auth?.user?.id)) throw new GatewayError('中转登录结果不完整。', 502);
      checkTestAccount(auth.user);
      const token = store.saveSession(auth.user, auth.access_token, auth.refresh_token, auth.expires_in);
      return send(res, 200, { user: auth.user }, { 'set-cookie': cookie(token) });
    }
    if (path === '/api/login/2fa' && req.method === 'POST') {
      const input = await parseJson(req);
      const auth = await gateway.login2FA(input.tempToken, input.code);
      if (!auth?.access_token || !Number.isSafeInteger(auth?.user?.id)) throw new GatewayError('验证码无效。', 401);
      checkTestAccount(auth.user);
      const token = store.saveSession(auth.user, auth.access_token, auth.refresh_token, auth.expires_in);
      return send(res, 200, { user: auth.user }, { 'set-cookie': cookie(token) });
    }
    if (path === '/api/demo-login' && req.method === 'POST') {
      if (!demo) throw new GatewayError('预览模式未开启。', 404);
      const auth = await gateway.login('demo', 'demo');
      const token = store.saveSession(auth.user, auth.access_token, null, auth.expires_in);
      return send(res, 200, { user: auth.user }, { 'set-cookie': cookie(token) });
    }
    const session = await authenticated(req);
    if (path === '/api/account/billing' || path.startsWith('/api/account/billing/')) return billing(req, res, path, session);
    if (path === '/api/admin/usage' && req.method === 'GET') {
      if (demo || integration) throw new GatewayError('当前环境不支持管理后台。', 403);
      const user = await gateway.profile(session.accessToken, session.context);
      if (!user || user.id !== session.user_id || user.status !== 'active' || user.role !== 'admin') {
        throw new GatewayError('当前账号没有管理后台权限。', 403, false, 'admin_required');
      }
      store.updateSession(session, { user });
      const query = new URL(req.url, 'http://studio.invalid').searchParams;
      const requestedDays = Number(query.get('days') || 30);
      if (![7, 30, 90].includes(requestedDays)) throw new GatewayError('统计周期无效。', 400);
      const local = store.usageStats(requestedDays);
      const keyLinks = store.connectedApiKeys();
      const byAccount = new Map();
      let actualCostAvailable = false;
      try {
        if (keyLinks.length && typeof gateway.apiKeysUsage === 'function') {
          const ids = [...new Set(keyLinks.map(item => item.keyId))];
          const costByKey = new Map();
          for (let offset = 0; offset < ids.length; offset += 100) {
            const response = await gateway.apiKeysUsage(session.accessToken, ids.slice(offset, offset + 100), session.context);
            const records = response?.stats ?? response?.items ?? response?.data?.stats ?? response ?? {};
            for (const link of keyLinks.filter(item => ids.slice(offset, offset + 100).includes(item.keyId))) {
              const value = Array.isArray(records)
                ? records.find(item => Number(item?.api_key_id ?? item?.key_id ?? item?.id) === link.keyId)
                : records?.[String(link.keyId)];
              if (!value || costByKey.has(link.keyId) || value.today_actual_cost == null || value.total_actual_cost == null) continue;
              const today = Number(value.today_actual_cost);
              const total = Number(value.total_actual_cost);
              if (![today, total].every(n => Number.isFinite(n) && n >= 0)) continue;
              const row = byAccount.get(link.userId) || { userId: link.userId, todayActualCost: 0, totalActualCost: 0 };
              row.todayActualCost += today;
              row.totalActualCost += total;
              byAccount.set(link.userId, row);
              costByKey.set(link.keyId, true);
            }
          }
          actualCostAvailable = costByKey.size === ids.length;
        }
      } catch {
        actualCostAvailable = false;
        byAccount.clear();
      }
      const actualCosts = [...byAccount.values()];
      const costTotals = actualCostAvailable ? {
        todayActualCost: actualCosts.reduce((sum, row) => sum + row.todayActualCost, 0),
        totalActualCost: actualCosts.reduce((sum, row) => sum + row.totalActualCost, 0)
      } : null;
      return send(res, 200, { local, upstream: { available: actualCostAvailable, ...costTotals, accounts: actualCosts } });
    }
    if (path === '/api/key-connection' && ['GET', 'POST'].includes(req.method)) {
      const input = req.method === 'GET' ? { groupId: Number(new URL(req.url, 'http://studio.invalid').searchParams.get('groupId')) } : await parseJson(req, 4096);
      if (!Number.isSafeInteger(input?.groupId) || input.groupId < 1) throw new GatewayError('请选择可用的生图分组。', 400);
      const groups = groupList(await gateway.groups(session.accessToken, session.context));
      if (!groups.some(group => group.id === input.groupId)) throw new GatewayError('当前账号不能使用所选分组。', 403);
      if (req.method === 'GET') return send(res, 200, await ensureKey.inspect(session, input.groupId));
      if (input.confirmed !== true || input.expectedKeyId !== null && (!Number.isSafeInteger(input.expectedKeyId) || input.expectedKeyId < 1)) {
        throw new GatewayError('请先检查连接，并明确确认创建新的生图 Key。', 400);
      }
      return send(res, 200, await ensureKey.reconnect(session, input.groupId, input.expectedKeyId));
    }
    if (path === '/api/editor/chat' && req.method === 'POST') {
      if (integration) throw new GatewayError('管理员生图联调入口暂不提供编辑对话，请使用普通登录入口。', 403);
      const input = await parseJson(req, 12 * 1024 * 1024);
      const result = await editor.submit(session, input);
      return send(res, result.status, result.result);
    }
    const editorRequest = /^\/api\/editor\/chat\/([^/]+)$/.exec(path);
    if (editorRequest && req.method === 'GET') return send(res, 200, editor.get(session, editorRequest[1]));
    if (path === '/api/logout' && req.method === 'POST') {
      if (sub2apiAccount) return sub2apiAccount.logout(store, req, res);
      store.db.prepare('DELETE FROM sessions WHERE id_hash=?').run(session.id_hash);
      if (session.refreshToken) void gateway.logout(session.refreshToken).catch(() => {});
      return send(res, 200, { ok: true }, { 'set-cookie': cookie('') + '; Max-Age=0' });
    }
    if (path === '/api/me' && req.method === 'GET') {
      const user = await gateway.profile(session.accessToken, session.context);
      if (!user || user.id !== session.user_id || user.status === 'disabled') throw new GatewayError('账号不可用。', 403);
      checkTestAccount(user);
      store.updateSession(session, { user });
      const groups = groupList(await gateway.groups(session.accessToken, session.context)).map(imageSelection.describeGroup);
      return send(res, 200, { user: { id: user.id, username: user.username, email: user.email, balance: user.balance }, isAdmin: !demo && !integration && user.status === 'active' && user.role === 'admin', groups, model: imageSelection.defaultModel, imageModels, chatModel, chatModels, demo, integration, features: { styleOptimization: true, ...(referenceLibrary ? { referenceLibrary:true } : {}) }, ...(sub2apiAccount ? { accountMode: 'sub2api', accountOrigin: sub2apiAccount.issuer, accountSecurityURL: sub2apiAccount.issuer + '/account/#security' } : {}) });
    }
    if (path === '/api/threads' && req.method === 'GET') return send(res, 200, { threads: store.threads(session.user_id) });
    if (path === '/api/threads' && req.method === 'POST') return send(res, 201, { thread: store.createThread(session.user_id) });
    const threadMatch = /^\/api\/threads\/([a-f0-9-]{36})$/.exec(path);
    if (threadMatch) {
      const thread = store.thread(threadMatch[1], session.user_id);
      if (!thread) throw new GatewayError('找不到这段创作记录。', 404);
      if (req.method === 'GET') return send(res, 200, { thread: { id: thread.id, title: thread.title }, messages: store.messages(thread.id, session.user_id) });
      if (req.method === 'PATCH') {
        const input = await parseJson(req, 4096);
        const title = typeof input?.title === 'string' ? input.title.trim() : '';
        if (!title || title.length > 60 || /[\u0000-\u001f\u007f]/.test(title)) throw new GatewayError('会话名称请填写 1–60 个字符，不含换行或控制字符。', 400);
        const updated = store.transaction(() => store.renameThread(thread.id, session.user_id, title));
        if (!updated) throw new GatewayError('这段会话已删除或无法修改。', 404);
        return send(res, 200, { thread: updated });
      }
      if (req.method === 'DELETE') {
        if (store.messages(thread.id, session.user_id).some((message) => ['queued', 'running'].includes(message.status))) {
          throw new GatewayError('这段创作仍在生成，完成后再删除。', 409);
        }
        store.deleteThread(thread.id, session.user_id);
        return send(res, 200, { ok: true });
      }
    }
    const mediaMatch = /^\/api\/media\/([a-f0-9-]{36})$/.exec(path);
    if (mediaMatch && req.method === 'GET') {
      const item = store.media(mediaMatch[1], session.user_id);
      if (!item) throw new GatewayError('图片已过期或不存在。', 404);
      res.writeHead(200, { 'content-type': item.mime, 'content-length': item.bytes.length, 'cache-control': sub2apiAccount ? 'private, no-store' : 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
      return res.end(item.bytes);
    }
    const revokeStyle = /^\/api\/style-selections\/([a-f0-9-]{36})\/revoke$/.exec(path);
    if (revokeStyle && req.method === 'POST') {
      // Tombstones also cancel a request that has not finished creating its plan yet.
      const result = store.transaction(() => store.revokeStyle(session.user_id, revokeStyle[1]));
      return send(res, 200, result);
    }
    if (path === '/api/style-plans' && req.method === 'POST') {
      if (integration) throw new GatewayError('管理员联调入口暂不提供风格方案，请使用本地预览或正式创作入口。', 403);
      const input = await parseJson(req);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new GatewayError('风格方案内容无效。', 400);
      const selectedChatModel = chatSelection.select(input.chatModel);
      const selectedImageModel = imageSelection.select(input.imageModel, Number(input.groupId));
      let optimizationMode;
      try { optimizationMode = normalizeStyleOptimization(input.styleOptimization); }
      catch (error) { throw new GatewayError(error.message, 400); }
      const clientRequestId = input.clientRequestId;
      const styleSelectionId = input.styleSelectionId;
      if (styleSelectionId !== undefined && (typeof styleSelectionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(styleSelectionId))) throw new GatewayError('风格选择编号无效。', 400);
      const assertStyleActive = () => {
        if (store.isStyleRevoked(session.user_id, styleSelectionId)) throw new GatewayError('这次风格选择已取消，请重新选择后再发送。', 409, false, 'style_revoked');
      };
      assertStyleActive();
      if (typeof clientRequestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(clientRequestId)) throw new GatewayError('请求编号无效。', 400);
      const repeated = () => {
        const previous = store.findRequest(session.user_id, clientRequestId);
        if (previous && (!(previous.proposal?.style || previous.context?.styleOptimization?.style) || previous.threadId !== input.threadId)) {
          throw new GatewayError('请求编号已被另一项创作使用，请重新提交。', 409);
        }
        return previous;
      };
      const duplicate = repeated();
      if (duplicate) return send(res, 200, { job: duplicate, duplicate: true });
      if (typeof input.threadId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.threadId)) throw new GatewayError('创作记录编号无效。', 400);
      const thread = store.thread(input.threadId, session.user_id);
      if (!thread) throw new GatewayError('请选择自己的创作记录。', 404);
      const count = Number(input.count ?? 1), groupId = Number(input.groupId), size = input.size ?? '2K';
      if (!Number.isInteger(count) || count < 1 || count > 4) throw new GatewayError('图片数量或尺寸无效。', 400);
      let geometry;
      try { geometry = resolveImageGeometry(size, input.aspectRatio ?? 'auto', input.pixelSize); }
      catch (error) { throw new GatewayError(error.message, 400); }
      if (input.references != null && !Array.isArray(input.references)) throw new GatewayError('参考图列表无效。', 400);
      const refs = input.references ?? [];
      if (refs.length > 4) throw new GatewayError('最多上传 4 张参考图。', 400);
      let compiled;
      try {
        compiled = compileStyleRecipe({ styleId: input.styleId, styleVersion: input.styleVersion,
          subject: input.subject, title: Object.hasOwn(input, 'title') ? input.title : '', hasReferences: refs.length > 0 });
      } catch (error) {
        if (error instanceof StyleRecipeError) throw new GatewayError(error.message, error.status, false, error.reason);
        throw error;
      }
      const groups = groupList(await gateway.groups(session.accessToken, session.context));
      if (!groups.some(item => item.id === groupId)) throw new GatewayError(`当前账号不能使用所选生图分组。${CONTACT}`, 403);
      // Another request or a deletion may have completed while permissions were checked.
      assertStyleActive();
      const existing = repeated();
      if (existing) return send(res, 200, { job: existing, duplicate: true });
      if (!store.thread(thread.id, session.user_id)) throw new GatewayError('创作记录已删除，请重新开始。', 404);
      let totalSize = 0;
      const parsed = refs.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new GatewayError('参考图无效。', 400);
        let image;
        if (item.mediaId) {
          image = store.media(item.mediaId, session.user_id);
          if (!image || !['input', 'output'].includes(image.kind)) throw new GatewayError('参考图片已过期或不属于当前账号，请重新上传。', 400);
        } else image = decodeUpload(item.dataUrl);
        totalSize += image.bytes.length;
        return { mime: image.mime, bytes: image.bytes };
      });
      if (totalSize > 24 * 1024 * 1024) throw new GatewayError('参考图总量超过 24 MB。', 413);
      const optimizationSnapshot = optimizationMode === 'professional' ? createStyleOptimizationSnapshot({
        compiled, subject: (input.subject ?? '').trim(), title: (input.title ?? '').trim(), model: selectedChatModel, demo, styleSelectionId
      }) : null;
      const background = resolveImageBackground(imageBackground(input.background), input.subject);
      const context = { enabled: false, imageModel: selectedImageModel, ...(background !== 'auto' ? { background } : {}), ...(geometry.pixelSize ? { pixelSize: geometry.pixelSize } : {}), ...(optimizationSnapshot ? { styleOptimization: optimizationSnapshot } : {}) };
      const settings = { size, count, aspectRatio: geometry.aspectRatio, groupId, imageModel: selectedImageModel, background, ...(geometry.pixelSize ? { pixelSize: geometry.pixelSize } : {}) };
      const subject = (input.subject ?? '').trim() || `参考图套用：${compiled.style.name}`, title = (input.title ?? '').trim();
      const job = store.transaction(() => {
        const record = store.createMessage(session.user_id, thread.id, {
          clientRequestId, prompt: subject + (title ? `\n标题：${title}` : ''), model: optimizationSnapshot ? selectedChatModel : selectedImageModel, kind: 'chat', ...settings, context
        });
        const referenceIds = parsed.map(item => store.addMedia(session.user_id, record.id, 'input', item.mime, item.bytes));
        store.setReferences(record.id, referenceIds);
        store.supersedePlans(thread.id, session.user_id);
        if (!optimizationSnapshot) store.finishChat(record.id, compiled.summary, {
          prompt: compiled.prompt, settings, referenceIds, context, style: compiled.style, styleInput: { subject, title }, ...(styleSelectionId ? { styleSelectionId } : {})
        });
        return store.getMessage(record.id, session.user_id);
      });
      if (optimizationSnapshot) {
        store.recordUsageEvent({ eventType: 'optimization_request', sourceId: job.id, userId: session.user_id,
          model: selectedChatModel, groupId, status: 'queued', createdAt: job.createdAt });
        try { queue.enqueue({ id: job.id, threadId: thread.id, sessionHash: session.id_hash,
          referenceIds: job.referenceIds, prompt: job.prompt, ...settings }); }
        catch (error) { store.updateMessage(job.id, 'failed', '专业优化请求未能进入队列。'); throw error; }
      }
      return send(res, optimizationSnapshot ? 202 : 201, { job: store.getMessage(job.id, session.user_id), duplicate: false });
    }
    const confirmation = /^\/api\/plans\/([a-f0-9-]{36})\/confirm$/.exec(path);
    if (confirmation && req.method === 'POST') {
      const input = await parseJson(req);
      if (input.confirmed !== true) throw new GatewayError('请先查看方案，再点击确认生成。', 400);
      const id = confirmation[1];
      let plan = store.contextJob(id);
      if (!plan || plan.userId !== session.user_id || plan.kind !== 'chat' || !plan.proposal) throw new GatewayError('找不到可确认的生图方案。', 404);
      const existing = plan.proposal.jobId && store.getMessage(plan.proposal.jobId, session.user_id);
      if (existing) return send(res, 200, { job: existing, plan: store.getMessage(id, session.user_id), duplicate: true });
      if (plan.proposal.style && store.isStyleRevoked(session.user_id, plan.proposal.styleSelectionId || id)) throw new GatewayError('该风格已取消，请重新整理生成方案。', 409, false, 'style_revoked');
      if (plan.proposal.state !== 'ready') throw new GatewayError('这份方案已被后续对话更新，请确认最新方案。', 409);
      if (plan.proposal.style && Object.hasOwn(input, 'prompt') && input.prompt !== plan.proposal.prompt) {
        throw new GatewayError('风格方案已锁定，请修改内容后重新查看生成方案。', 409);
      }
      const prompt = plan.proposal.style ? plan.proposal.prompt : (typeof input.prompt === 'string' ? input.prompt.trim() : plan.proposal.prompt);
      if (!prompt || prompt.length > 4000) throw new GatewayError('确认提示词须为 1～4000 字。', 400);
      const groups = groupList(await gateway.groups(session.accessToken, session.context));
      // Re-read after awaiting the gateway: a new chat or another confirmation may have won the race.
      plan = store.contextJob(id);
      if (!plan || plan.userId !== session.user_id) throw new GatewayError('方案已过期，请重新整理。', 404);
      if (plan.proposal.jobId) return send(res, 200, { job: store.getMessage(plan.proposal.jobId, session.user_id), plan: store.getMessage(id, session.user_id), duplicate: true });
      if (plan.proposal.style && store.isStyleRevoked(session.user_id, plan.proposal.styleSelectionId || id)) throw new GatewayError('该风格已取消，请重新整理生成方案。', 409, false, 'style_revoked');
      if (plan.proposal.state !== 'ready') throw new GatewayError('这份方案已被后续对话更新，请确认最新方案。', 409);
      const { size, count, aspectRatio, groupId, pixelSize } = plan.proposal.settings;
      const background = imageBackground(plan.proposal.settings.background);
      if (Object.hasOwn(input, 'background') && input.background !== background) throw new GatewayError('方案的背景设置已锁定，请重新整理方案后再切换。', 409, false, 'background_locked');
      const selectedImageModel = imageSelection.stored(plan.proposal.settings.imageModel, groupId);
      try { resolveImageGeometry(size, aspectRatio, pixelSize); } catch(error) { throw new GatewayError(error.message,400); }
      if (Object.hasOwn(input, 'imageModel') && input.imageModel !== selectedImageModel) throw new GatewayError('方案的生图模型已锁定，请重新整理方案后再切换。', 409, false, 'image_model_locked');
      if (!groups.some(item => item.id === groupId)) throw new GatewayError('当前账号不能使用该方案的生图分组，请重新选择分组并整理方案。', 403);
      const images = plan.proposal.referenceIds.map(mediaId => store.media(mediaId, session.user_id));
      if (images.some(item => !item)) throw new GatewayError('方案中的参考图已过期，请重新上传后整理方案。', 400);
      if (images.reduce((n, item) => n + item.bytes.length, 0) > 24 * 1024 * 1024) throw new GatewayError('参考图总量超过 24 MB。', 413);
      const job = store.transaction(() => {
        const record = store.createMessage(session.user_id, plan.threadId, {
          clientRequestId: `confirmed-plan:${id}`, prompt, model: selectedImageModel, size, count, aspectRatio, groupId,
          context: { ...plan.proposal.context, ...(background !== 'auto' ? { background } : {}), ...(pixelSize ? { pixelSize } : {}), planId: id, ...(plan.proposal.style ? { style: plan.proposal.style } : {}), ...(plan.proposal.optimization ? { optimization: plan.proposal.optimization } : {}) }
        });
        const references = images.map(item => store.addMedia(session.user_id, record.id, 'input', item.mime, item.bytes));
        store.setReferences(record.id, references); store.markConfirmed(id, record.id, prompt);
        return store.getMessage(record.id, session.user_id);
      });
      store.recordUsageEvent({ eventType: 'image_request', sourceId: job.id, userId: session.user_id,
        model: selectedImageModel, groupId, quantity: count, status: 'queued', createdAt: job.createdAt });
      try { queue.enqueue({ id: job.id, threadId: plan.threadId, sessionHash: session.id_hash, referenceIds: job.referenceIds, prompt, size, count, groupId, aspectRatio }); }
      catch (error) { store.updateMessage(job.id, 'failed', '生图请求未能进入队列。'); throw error; }
      return send(res, 202, { job: store.getMessage(job.id, session.user_id), plan: store.getMessage(id, session.user_id), duplicate: false });
    }
    if ((path === '/api/jobs' || path === '/api/chat') && req.method === 'POST') {
      const chat = path === '/api/chat';
      if (chat && integration) throw new GatewayError('管理员联调入口暂不提供对话，请使用正式对话入口。', 403);

      const input = await parseJson(req);
      const clientRequestId = String(input.clientRequestId || '');
      if (!/^[a-f0-9-]{36}$/i.test(clientRequestId)) throw new GatewayError('请求编号无效。', 400);
      const duplicate = store.findRequest(session.user_id, clientRequestId);
      if (duplicate) return send(res, 200, { job: duplicate, duplicate: true });
      const thread = store.thread(input.threadId, session.user_id);
      if (!thread) throw new GatewayError('请选择创作记录。', 404);
      if (input.useContext != null && typeof input.useContext !== 'boolean') throw new GatewayError('上下文设置无效。', 400);
      const selectedChatModel = chat ? chatSelection.select(input.chatModel) : null;
      const groupId = Number(input.groupId);
      const selectedImageModel = imageSelection.select(input.imageModel, groupId, !chat);
      const background = resolveImageBackground(imageBackground(input.background), input.prompt);
      const context = { enabled: chat ? input.useContext !== false : input.useContext === true, imageModel: selectedImageModel, ...(background !== 'auto' ? { background } : {}) };
      if (context.enabled && Object.hasOwn(input, 'contextParentId')) {
        if (input.contextParentId !== null) {
          if (typeof input.contextParentId !== 'string') throw new GatewayError('上下文记录无效。', 400);
          const parent = store.getMessage(input.contextParentId, session.user_id);
          if (!parent || parent.threadId !== thread.id || !['done','partial'].includes(parent.status) || !parent.images.length
            || !store.media(parent.images[0].id, session.user_id)) throw new GatewayError('所选上下文不属于当前会话或已过期。', 400);
        }
        context.parentId = input.contextParentId;
      }
      let prompt = String(input.prompt || '').trim();
      const count = Number(input.count ?? 1), size = String(input.size ?? '2K');
      if (selectedImageModel === SEEDREAM_MODEL) {
        validateSeedreamRequest({ ...input, size, count, background });
      }
      if (!prompt || prompt.length > 4000) throw new GatewayError('提示词长度应在 1 到 4000 字之间。', 400);
      if (!Number.isInteger(count) || count < 1 || count > 4) throw new GatewayError('图片数量或尺寸无效。', 400);
      let geometry;
      try { geometry = resolveImageGeometry(size, input.aspectRatio ?? 'auto', input.pixelSize); }
      catch (error) { throw new GatewayError(error.message, 400); }
      if (integration && count !== 1) throw new GatewayError('本轮联调每次只生成 1 张图片。', 400);
      const groups = groupList(await gateway.groups(session.accessToken, session.context));
      if (!groups.some((item) => item.id === groupId)) throw new GatewayError(`当前账号不能使用所选生图分组。${CONTACT}`, 403);
      const refs = Array.isArray(input.references) ? input.references : [];
      if (refs.length > 4) throw new GatewayError('最多上传 4 张参考图。', 400);
      let totalSize = 0;
      const parsed = refs.map((item) => {
        if (!item || typeof item !== 'object') throw new GatewayError('参考图无效。', 400);
        if (item.mediaId) {
          const old = store.media(item.mediaId, session.user_id);
          if (!old || !['input', 'output'].includes(old.kind)) throw new GatewayError('参考图片已过期，请重新上传。', 400);
          totalSize += old.bytes.length;
          return { mime: old.mime, bytes: old.bytes };
        }
        const image = decodeUpload(item.dataUrl);
        totalSize += image.bytes.length;
        return image;
      });
      if (totalSize > 24 * 1024 * 1024) throw new GatewayError('参考图总量超过 24 MB。', 413);
      if (geometry.pixelSize) context.pixelSize = geometry.pixelSize;
      if (!chat) {
        context.generationMode = 'direct'; context.userPrompt = prompt;
        if (input.styleId !== undefined) {
          if (input.styleSelectionId !== undefined && (typeof input.styleSelectionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.styleSelectionId))) throw new GatewayError('风格选择编号无效。',400);
          if (store.isStyleRevoked(session.user_id,input.styleSelectionId)) throw new GatewayError('风格已取消，请重新选择。',409);
          try {
            const compiled = compileStyleRecipe({styleId:input.styleId,styleVersion:input.styleVersion,subject:Object.hasOwn(input,'styleSubject')?input.styleSubject:prompt,title:input.title ?? '',hasReferences:parsed.length>0});
            prompt=compiled.prompt;context.style=compiled.style;context.styleSubject=Object.hasOwn(input,'styleSubject')?input.styleSubject:context.userPrompt;context.styleTitle=input.title ?? '';
          } catch(error) { if (error instanceof StyleRecipeError) throw new GatewayError(error.message,error.status,false,error.reason); throw error; }
        }
      }
      const existing = store.findRequest(session.user_id, clientRequestId);
      if (existing) return send(res, 200, { job: existing, duplicate: true });
      if (integration && store.db.prepare('SELECT count(*) AS n FROM messages').get().n >= integration.maxJobs) {
        throw new GatewayError(`本轮 ${integration.maxJobs} 个测试请求已用完，请先核对结果和扣费后再继续。`, 429);
      }
      const message = store.createMessage(session.user_id, thread.id, { clientRequestId, prompt, model: chat ? selectedChatModel : selectedImageModel, kind: chat ? 'chat' : 'image', count, size, groupId, aspectRatio: geometry.aspectRatio, context });
      if (chat) store.supersedePlans(thread.id, session.user_id);
      try {
        const referenceIds = parsed.map((item) => store.addMedia(session.user_id, message.id, 'input', item.mime, item.bytes));
        store.setReferences(message.id, referenceIds);
        store.recordUsageEvent({ eventType: chat ? 'chat_request' : 'image_request', sourceId: message.id,
          userId: session.user_id, model: chat ? selectedChatModel : selectedImageModel, groupId,
          quantity: chat ? 1 : count, status: 'queued', createdAt: message.createdAt });
        queue.enqueue({ id: message.id, threadId: thread.id, sessionHash: session.id_hash, referenceIds, prompt, size, count, groupId, aspectRatio: geometry.aspectRatio });
      } catch (error) {
        store.updateMessage(message.id, 'failed', '保存参考图失败，请重试。');
        throw error;
      }
      return send(res, 202, { job: store.getMessage(message.id, session.user_id), duplicate: false });
    }
    const jobMatch = /^\/api\/jobs\/([a-f0-9-]{36})$/.exec(path);
    if (jobMatch && req.method === 'GET') {
      const job = store.getMessage(jobMatch[1], session.user_id);
      if (!job) throw new GatewayError('找不到生成任务。', 404);
      return send(res, 200, { job });
    }
    throw new GatewayError('页面不存在。', 404);
  }
  const dist = options.distDir ? resolve(options.distDir) : join(APP_ROOT, 'dist');
  const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
  let closing = false, closePromise;
  const inFlight = new Set();
  async function handleRequest(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname;
    try {
      if (closing) throw new GatewayError('服务正在更新，请稍后再试。', 503);
      if (sub2apiAccount && !(path === '/api/health' && req.method === 'GET') && await sub2apiAccount.handle(req, res)) return;
      if (referenceLibrary && path.startsWith('/reference-library/')) return referenceLibrary.handle(req, res, path);
      if (path === '/api' || path.startsWith('/api/')) return await api(req, res, path);
      if (path === '/auth' || path.startsWith('/auth/') || path === '/v1' || path.startsWith('/v1/')) throw new GatewayError('页面不存在。', 404);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new GatewayError('页面不存在。', 404);
      const target = resolve(dist, `.${path === '/' ? '/index.html' : path}`);
      const found = target.startsWith(dist + sep) && (() => { try { return statSync(target).isFile(); } catch { return false; } })();
      const file = found ? target : join(dist, '404.html');
      const bytes = readFileSync(file);
      res.writeHead(found ? 200 : 404, { 'content-type': mimeTypes[extname(file)] || 'application/octet-stream', 'content-length': bytes.length, 'cache-control': !found || file.endsWith('index.html') ? 'no-store' : 'public, max-age=86400' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      if (res.headersSent) return res.end();
      const known = error instanceof GatewayError;
      send(res, known ? error.status : 500, { error: known ? error.message : '服务暂时不可用，请联系管理员微信 panrui12。', ...(known ? { code: error.reason } : {}) });
    }
  }
  const server = createServer((req, res) => {
    const operation = handleRequest(req, res);
    inFlight.add(operation);
    operation.finally(() => inFlight.delete(operation)).catch(() => {});
  });
  async function close() {
    if (closePromise) return closePromise;
    closing = true;
    clearInterval(cleanupTimer);
    closePromise = (async () => {
      const stopped = server.listening ? new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) : Promise.resolve();
      await Promise.all([...inFlight]);
      await stopped;
      await queue.close();
      await editor.close();
      store.close();
      await sub2apiAccount?.close();
    })();
    return closePromise;
  }
  return { server, store, queue, editor, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.LEGACY_SUB2API_ACCOUNT_CONFIG && !process.env.SUB2API_ACCOUNT_CONFIG) throw new Error('Legacy Studio consumer requires the primary configuration');
  if (process.env.SUB2API_ACCOUNT_CONFIG && (process.env.RITEL_ACCOUNT_CONFIG || process.env.DEMO_MODE === '1' || process.env.SSO_ENABLED === '1')) throw new Error('Central account mode cannot share another login runtime');
  let sub2apiAccount = process.env.SUB2API_ACCOUNT_CONFIG ? await loadSub2apiAccountRuntime(process.env.SUB2API_ACCOUNT_CONFIG) : null;
  if (process.env.LEGACY_SUB2API_ACCOUNT_CONFIG) {
    let legacy;
    try {
      legacy = await loadSub2apiAccountRuntime(process.env.LEGACY_SUB2API_ACCOUNT_CONFIG);
      sub2apiAccount = createDualOriginSub2apiAccount(sub2apiAccount, legacy);
    } catch (error) { await sub2apiAccount?.close(); await legacy?.close(); throw error; }
  }
  if (process.argv.includes('--check-config')) {
    if (process.argv.length !== 3 || !sub2apiAccount) throw new Error('Explicit central account configuration required for --check-config');
    await sub2apiAccount.close();
    console.log('Studio central account configuration valid; consumer schema initialized; no listener, native request or business database opened');
  } else {
    const app = createApplication({ sub2apiAccount });
    const port = Number(process.env.PORT) || 8788;
    const host = process.env.HOST || '127.0.0.1';
    app.server.listen(port, host, () => console.log(`Image studio ready at http://${host}:${port}`));
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
      void app.close().catch(() => { console.error('Studio shutdown did not complete; preserve current state before restart'); process.exitCode = 1; });
    });
  }
}
