import { randomUUID } from 'node:crypto';
import { GatewayError } from './gateway.mjs';

const methodNames = new Map([
  ['wxpay', '微信支付'], ['alipay', '支付宝'], ['gelv', '微信小程序'], ['gelv_alipay', '支付宝收银台'],
  ['stripe', '银行卡'], ['airwallex', 'Airwallex'], ['squarespace', 'Squarespace'],
  ['binance_pay', 'Binance Pay'], ['okx_pay', 'OKX Pay']
]);
const inStudio = new Set(['wxpay', 'alipay', 'gelv', 'gelv_alipay']);
const purchaseUrl = 'https://dash.ritel.si/purchase';
const methodId = id => id === 'alipay_direct' || id === 'wxpay_direct' ? id.slice(0, -7) : id;
const invalidQuote = () => new GatewayError('报价已变动或失效，请重新获取报价后再确认。', 409, false, 'quote_expired');
const uncertainOrder = () => new GatewayError('充值订单结果待核对，请先查看订单记录，勿重复创建。', 502, true, 'payment_order_uncertain');
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const minimum = values => values.filter(Boolean).length ? Math.min(...values.filter(Boolean)) : null;
function cents(value) {
  if (!['number', 'string'].includes(typeof value) || !/^\d{1,7}(?:\.\d{1,2})?$/.test(String(value))) return null;
  return Math.round(Number(value) * 100);
}
const money = value => cents(value) == null ? null : cents(value) / 100;
const currency = value => typeof value === 'string' && /^[A-Z]{3,5}$/.test(value) ? value : '';
function link(value, type) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    if (type === 'gelv_alipay' && (url.origin !== 'https://alar1c.cn' || url.pathname !== '/partner-pay/' || url.search)) return '';
    return url.href;
  } catch { return ''; }
}
function qr(value) {
  if (typeof value !== 'string' || value.length > 131072) return '';
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(value)) return value;
  if (value.length <= 4096 && /^(?:weixin|alipays?):\/\//i.test(value)) return value;
  return link(value);
}
function checkoutView(info) {
  const methods = new Map();
  for (const [rawId, config] of Object.entries(info?.methods || {})) {
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(rawId) || !config || typeof config !== 'object') continue;
    const id = methodId(rawId);
    if (rawId !== id && methods.has(id)) continue;
    const cashInput = id === 'gelv_alipay';
    const fixed = id === 'gelv';
    const requiresQuote = info.balance_retail_pricing_enabled === true || cashInput || fixed;
    const options = fixed && Array.isArray(config.topup_options) ? config.topup_options.map(o => money(o?.credits)).filter(n => n > 0) : [];
    const remaining = config.daily_limit === 0 ? null : money(config.daily_remaining);
    const min = Math.max(0.01, fixed ? 0 : positive(info.global_min) || 0, (!requiresQuote || cashInput) ? positive(config.single_min) || 0 : 0);
    const max = minimum([fixed ? null : positive(info.global_max), cashInput ? 50 : null,
      ...(!requiresQuote || cashInput ? [positive(config.single_max), positive(remaining)] : [])]);
    methods.set(id, {
      id, name: typeof config.display_name === 'string' && config.display_name.trim() ? config.display_name.slice(0, 60) : methodNames.get(id) || id,
      currency: currency(config.currency), min, max, options, cashInput, requiresQuote,
      external: !inStudio.has(id) || (fixed && !options.length),
      available: config.available === true && remaining !== 0 && (!max || min <= max),
      singleMin: positive(config.single_min), singleMax: minimum([positive(config.single_max), positive(remaining)])
    });
  }
  return { balanceDisabled: info?.balance_disabled === true, multiplier: positive(info?.balance_recharge_multiplier) || 1,
    hasBonus: !!info?.recharge_bonus_tiers?.length, methods: [...methods.values()], purchaseUrl };
}
function quoteView(value, method, amount) {
  const q = value?.retail_quote;
  const payAmount = money(q?.pay_amount), credit = positive(q?.credited_amount_usd);
  const expiresAt = Date.parse(q?.expires_at);
  if (!value?.quote_token || typeof value.quote_token !== 'string' || !payAmount || !credit || !currency(q.currency) ||
      !(expiresAt > Date.now()) || (method.cashInput ? payAmount : credit) !== amount ||
      (method.cashInput && (q.currency !== 'CNY' || !q.cash_amount_input || q.credit_by_channel?.alipay_web !== credit)) ||
      (method.singleMin && payAmount < method.singleMin) || (method.singleMax && payAmount > method.singleMax)) throw invalidQuote();
  const credits = method.id === 'gelv' ? [q.credit_by_channel?.wechat_virtual, q.credit_by_channel?.apple_iap] : [credit];
  if (!credits.every(n => positive(n) === n && n != null)) throw invalidQuote();
  return { payAmount, currency: q.currency, credits, expiresAt };
}
function orderView(order, userId, creating = false) {
  if (!order || ((!creating || order.user_id != null) && Number(order.user_id) !== userId) ||
      ((!creating || order.order_type != null) && order.order_type !== 'balance')) return null;
  const id = Number(order.id ?? order.order_id);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const paymentType = String(order.payment_type || '').slice(0, 32);
  const status = String(order.status || (creating ? 'PENDING' : 'UNKNOWN')).toUpperCase().slice(0, 32);
  const expired = order.expires_at && !(Date.parse(order.expires_at) > Date.now());
  const payable = status === 'PENDING' && !order.refund_reconciliation_pending && !expired;
  return { id, amount: positive(order.amount), payAmount: money(order.pay_amount), currency: currency(order.currency), paymentType, status,
    outTradeNo: typeof order.out_trade_no === 'string' && order.out_trade_no.length <= 128 ? order.out_trade_no : '',
    createdAt: typeof order.created_at === 'string' ? order.created_at : '', expiresAt: typeof order.expires_at === 'string' ? order.expires_at : '',
    paymentBlocked: !!(order.refund_reconciliation_pending || expired),
    qrCode: payable && paymentType !== 'gelv_alipay' ? qr(order.qr_code) : '',
    paymentUrl: payable ? link(order.pay_url || order.payment_url || order.oauth?.authorize_url, paymentType) : '' };
}

export function createBilling({ store, gateway, requestPublicOrigin, parseJson, send, disabled }) {
  // Keep short-lived gateway quotes in the issuing process, scoped to this login.
  const quotes = new Map();
  return async function billing(req, res, path, session) {
    if (disabled || !gateway.paymentCheckoutInfo) throw new GatewayError('当前环境不支持充值。', 403);
    const { accessToken, context, user_id: userId, id_hash: owner } = session;
    const base = '/api/account/billing';
    const orders = base + '/orders';
    function track(order, created = false) {
      const values = { amountCents: cents(order.payAmount), creditedCents: order.amount == null ? null : Math.round(order.amount * 100),
        currency: order.currency, status: order.status };
      if (created) store.recordUsageEvent({ eventType: 'balance_topup', sourceId: String(order.id), userId, ...values });
      else store.refreshTopup(userId, order.id, values);
    }
    if (path === base && req.method === 'GET') {
      return send(res, 200, { checkout: checkoutView(await gateway.paymentCheckoutInfo(accessToken, context)) });
    }
    if (path === orders && req.method === 'GET') {
      const history = await gateway.paymentOrders(accessToken, 1, 30, context);
      const rows = Array.isArray(history) ? history : history?.items ?? history?.orders ?? history?.list;
      if (!Array.isArray(rows)) throw new GatewayError('订单列表暂不可用。', 502);
      const visible = rows.map(row => orderView(row, userId)).filter(Boolean);
      for (const order of visible) track(order);
      return send(res, 200, { orders: visible });
    }
    if ((path === orders || path === base + '/quote') && req.method === 'POST') {
      const input = await parseJson(req, 4096);
      const amount = money(input?.amount);
      if (!amount || typeof input.paymentType !== 'string' || Object.keys(input).some(key => !['amount', 'paymentType', 'quoteId'].includes(key))) {
        throw new GatewayError('请填写有效金额并选择支付方式。', 400);
      }
      const checkout = checkoutView(await gateway.paymentCheckoutInfo(accessToken, context));
      const method = checkout.methods.find(item => item.id === input.paymentType);
      if (checkout.balanceDisabled) throw new GatewayError('当前账户暂不支持余额充值。', 403);
      if (!method?.available || method.external) throw new GatewayError('请在中转站支付页面使用该方式。', 400);
      if (amount < method.min || method.max && amount > method.max || method.options.length && !method.options.includes(amount)) {
        throw new GatewayError('金额超出当前支付方式的可用范围，请检查后重试。', 400);
      }
      const body = { amount, payment_type: method.id, order_type: 'balance' };
      const now = Date.now();
      for (const [id, item] of quotes) if (item.view.expiresAt <= now) quotes.delete(id);
      if (path === base + '/quote') {
        if (!method.requiresQuote || !gateway.paymentQuote) throw invalidQuote();
        const result = await gateway.paymentQuote(accessToken, body, context);
        const view = quoteView(result, method, amount);
        const quoteId = randomUUID();
        if (quotes.size >= 1024) quotes.delete(quotes.keys().next().value);
        quotes.set(quoteId, { owner, amount, method: method.id, token: result.quote_token, view });
        return send(res, 200, { quote: { ...view, quoteId } });
      }
      const quote = quotes.get(input.quoteId);
      if (method.requiresQuote || input.quoteId !== undefined) {
        if (!method.requiresQuote || !quote || quote.owner !== owner || quote.amount !== amount || quote.method !== method.id ||
            method.singleMin && quote.view.payAmount < method.singleMin || method.singleMax && quote.view.payAmount > method.singleMax) throw invalidQuote();
        quotes.delete(input.quoteId);
        body.quote_token = quote.token;
      }
      let result;
      try {
        result = await gateway.createPaymentOrder(accessToken, { ...body, payment_source: 'hosted_redirect',
          return_url: new URL('/#billing', requestPublicOrigin(req)).href,
          is_mobile: !['wxpay','alipay'].includes(method.id) && /Android|iPhone|iPad|iPod/i.test(req.headers['user-agent'] || '') }, context);
      } catch (error) {
        if (!error?.status || error.status >= 500) throw uncertainOrder();
        throw error;
      }
      const order = orderView(result, userId, true);
      if (!order) throw uncertainOrder();
      order.paymentType ||= method.id;
      order.currency ||= method.currency;
      if (methodId(order.paymentType) !== method.id || quote && (order.payAmount !== quote.view.payAmount ||
          order.currency !== quote.view.currency || !quote.view.credits.includes(order.amount))) throw uncertainOrder();
      if (method.id === 'gelv_alipay') {
        order.qrCode = '';
        order.paymentUrl = link(order.paymentUrl, method.id);
      }
      track(order, true);
      return send(res, 201, { order });
    }
    const detail = /^\/api\/account\/billing\/orders\/(\d+)$/.exec(path);
    const verify = path === orders + '/verify' && req.method === 'POST';
    if (detail && req.method === 'GET' || verify) {
      const input = verify ? await parseJson(req, 4096) : null;
      const id = Number(verify ? input?.id : detail[1]);
      if (!Number.isSafeInteger(id) || id < 1 || verify && (typeof input?.outTradeNo !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.outTradeNo))) {
        throw new GatewayError('订单信息无效。', 400);
      }
      async function readOrder() {
        const order = orderView(await gateway.paymentOrder(accessToken, id, context), userId);
        if (order?.id !== id || verify && order.outTradeNo !== input.outTradeNo) throw new GatewayError('找不到这笔余额充值订单。', 404);
        return order;
      }
      let order = await readOrder();
      if (verify && order.status === 'PENDING') {
        await gateway.verifyPaymentOrder(accessToken, order.outTradeNo, context);
        order = await readOrder();
      }
      track(order);
      return send(res, 200, { order });
    }
    throw new GatewayError('页面不存在。', 404);
  };
}
