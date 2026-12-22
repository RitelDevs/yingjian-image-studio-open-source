import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { ArrowUpRight, CheckCircle2, Clock3, ExternalLink, LoaderCircle, QrCode, RefreshCw, Wallet, X } from 'lucide-react';
import './billing-dialog.css';

const statusLabels = {
  PENDING: '待付款', RECHARGING: '到账处理中', PAID: '已付款', COMPLETED: '已到账',
  EXPIRED: '已过期', CANCELLED: '已取消', FAILED: '未完成', REFUNDED: '已退款',
  PARTIALLY_REFUNDED: '部分退款'
};
const paidStatuses = new Set(['COMPLETED']);
const pendingStatuses = new Set(['PENDING', 'PAID', 'RECHARGING']);
const paymentUrl = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
};
const money = value => value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '—';
const paymentText = order => `${money(order.payAmount ?? order.amount)} ${order.currency || ''}`;
const channelLabel = method => ['wxpay', 'alipay'].includes(method?.id) ? '扫码支付' : '支付页面';

function BillingDialog({ call, balance, onClose, onBalanceRefresh }) {
  const dialog = useRef(null), creditedOrder = useRef(null), busyRequest = useRef(false);
  const [tab, setTab] = useState(() => location.hash === '#billing' ? 'orders' : 'recharge');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const orderRevision = useRef(0);
  const [checkout, setCheckout] = useState(null);
  const [orders, setOrders] = useState([]);
  const [amount, setAmount] = useState('');
  const [paymentType, setPaymentType] = useState('');
  const [activeOrder, setActiveOrder] = useState(null);
  const [qrImage, setQrImage] = useState('');
  const [qrError, setQrError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const methods = useMemo(() => (checkout?.methods || []).filter(method => method.available && method.dailyRemaining !== 0), [checkout]);
  const selectedMethod = methods.find(method => method.id === paymentType);
  const lowerBound = selectedMethod?.min || 0.01;
  const upperBound = selectedMethod?.max;
  const fixedAmounts = selectedMethod?.options || [];
  const amountValue = Number(amount);
  const validAmount = amount.trim() !== '' && /^\d{1,7}(?:\.\d{1,2})?$/.test(amount) &&
    Number.isFinite(amountValue) && amountValue > 0 && amountValue >= lowerBound &&
    (upperBound == null || amountValue <= upperBound) && (!fixedAmounts.length || fixedAmounts.includes(amountValue));
  const suggestions = fixedAmounts.length ? fixedAmounts : [10, 20, 50, 100].filter(value =>
    value >= lowerBound && (upperBound == null || value <= upperBound));
  const needsQuote = selectedMethod?.requiresQuote && !selectedMethod.external;
  const quoteKey = needsQuote && validAmount && tab === 'recharge' ? `${paymentType}:${amount}:${quoteAttempt}` : '';
  const currentQuote = quoteKey && quote?.key === quoteKey ? quote : null;
  const canCreate = validAmount && selectedMethod && !selectedMethod.external && (!needsQuote || currentQuote);

  useEffect(() => {
    setQuote(null); setQuoteError('');
    if (!quoteKey) return;
    const controller = new AbortController();
    let expiry;
    const timer = window.setTimeout(async () => {
      try {
        const { quote } = await call('/api/account/billing/quote', {
          method: 'POST', body: JSON.stringify({ amount, paymentType }), signal: controller.signal
        });
        if (controller.signal.aborted) return;
        setQuote({ ...quote, key: quoteKey });
        expiry = window.setTimeout(() => { setQuote(null); setQuoteError('报价已过期'); }, Math.max(0, quote.expiresAt - Date.now()));
      } catch (issue) { if (!controller.signal.aborted) setQuoteError(issue.message || '暂时无法获取报价'); }
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); window.clearTimeout(expiry); };
  }, [call, quoteKey, amount, paymentType]);

  function selectMethod(method) {
    setPaymentType(method?.id || '');
    setAmount(value => method?.options?.length ? String(method.options[0]) :
      value && Number(value) >= method?.min && (!method.max || Number(value) <= method.max) ? value :
      String(Math.min(method?.max || Infinity, Math.max(method?.min || 0, 10))));
    setError('');
  }

  const loadCheckout = useCallback(async () => {
    const value = await call('/api/account/billing');
    setCheckout(value.checkout);
    const available = value.checkout.methods.filter(method => method.available);
    selectMethod(available.find(method => !method.external) || available[0]);
  }, [call]);
  const loadOrders = useCallback(async () => {
    const value = await call('/api/account/billing/orders');
    setOrders(value.orders || []);
    return value.orders || [];
  }, [call]);
  const refreshOrder = useCallback(async id => {
    const revision = ++orderRevision.current;
    const value = await call('/api/account/billing/orders/' + id);
    if (revision !== orderRevision.current) return;
    const order = value.order;
    setActiveOrder(previous => previous?.id === order.id && order.status === 'PENDING' && !order.qrCode && !order.paymentUrl && !order.paymentBlocked
      ? { ...order, qrCode: previous.qrCode, paymentUrl: previous.paymentUrl } : order);
    setOrders(current => current.map(item => item.id === order.id ? order : item));
    if (paidStatuses.has(order.status) && creditedOrder.current !== order.id) {
      await onBalanceRefresh();
      creditedOrder.current = order.id;
    }
    return order;
  }, [call, onBalanceRefresh]);

  useEffect(() => {
    const previous = document.activeElement;
    dialog.current.showModal();
    dialog.current.querySelector('.billing-close')?.focus();
    void Promise.all([loadCheckout(), loadOrders()])
      .catch(issue => setError(issue.message || '充值信息暂不可用，请稍后重试。'))
      .finally(() => setLoading(false));
    return () => {
      dialog.current?.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [loadCheckout, loadOrders]);

  useEffect(() => {
    const code = activeOrder?.status === 'PENDING' && activeOrder.qrCode || '';
    setQrImage('');
    setQrError('');
    if (!code) return;
    if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(code)) {
      setQrImage(code);
      return;
    }
    if (code.length > 4096 || !/^(?:https:\/\/|weixin:|alipay(?:s)?:)/i.test(code)) {
      setQrError('支付渠道没有返回可显示的二维码。');
      return;
    }
    let current = true;
    QRCode.toDataURL(code, { width: 240, margin: 1, errorCorrectionLevel: 'M' })
      .then(image => { if (current) setQrImage(image); })
      .catch(() => { if (current) setQrError('二维码暂时无法显示，请使用支付页面继续。'); });
    return () => { current = false; };
  }, [activeOrder?.qrCode, activeOrder?.status]);

  useEffect(() => {
    if (busy || tab !== 'pay' || !activeOrder || !pendingStatuses.has(activeOrder.status)) return;
    let stopped = false;
    async function poll() {
      if (!document.hidden && !busyRequest.current) await refreshOrder(activeOrder.id).catch(() => {});
      if (!stopped) timer = window.setTimeout(poll, 5000);
    }
    let timer = window.setTimeout(poll, 5000);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [activeOrder?.id, activeOrder?.status, refreshOrder, tab, busy]);

  async function createOrder(event) {
    event.preventDefault();
    if (busyRequest.current || !canCreate) return;
    if (currentQuote && currentQuote.expiresAt <= Date.now()) { setQuoteAttempt(n => n + 1); return; }
    orderRevision.current++;
    busyRequest.current = true; setBusy(true); setError('');
    try {
      const result = await call('/api/account/billing/orders', {
        method: 'POST', body: JSON.stringify({ amount, paymentType, quoteId: currentQuote?.quoteId })
      });
      setActiveOrder(result.order);
      setTab('pay');
      if (paidStatuses.has(result.order.status)) await onBalanceRefresh().catch(() => setError('余额刷新失败，请稍后刷新状态。'));
      await loadOrders().catch(() => {});
    } catch (issue) {
      const uncertain = !issue.status || issue.code === 'payment_order_uncertain' || issue.status >= 500;
      if (uncertain) setTab('orders');
      else if (needsQuote) setQuoteAttempt(n => n + 1);
      setError(uncertain ? '订单结果暂未确认，请先刷新订单列表检查，勿重复创建。' : issue.message);
      await loadOrders().catch(() => {});
    } finally { busyRequest.current = false; setBusy(false); }
  }

  async function verifyOrder() {
    if (!activeOrder?.outTradeNo || busyRequest.current) return;
    orderRevision.current++;
    busyRequest.current = true; setBusy(true); setError('');
    try {
      const result = await call('/api/account/billing/orders/verify', {
        method: 'POST', body: JSON.stringify({ id: activeOrder.id, outTradeNo: activeOrder.outTradeNo })
      });
      setActiveOrder(result.order);
      await loadOrders().catch(() => {});
      if (paidStatuses.has(result.order.status) && creditedOrder.current !== result.order.id) {
        await onBalanceRefresh();
        creditedOrder.current = result.order.id;
      }
    } catch (issue) { setError(issue.message || '暂时无法确认订单状态，请稍后重试。'); }
    finally { busyRequest.current = false; setBusy(false); }
  }

  async function showOrder(order) {
    setError('');
    try { await refreshOrder(order.id); setTab('pay'); }
    catch (issue) { setError(issue.message || '订单详情暂不可用。'); }
  }

  function close() { if (!busy) onClose(); }
  return createPortal(<dialog ref={dialog} className="billing-dialog" aria-labelledby="billing-title" aria-describedby="billing-description"
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    }}>
    <header className="billing-header">
      <div className="billing-heading">
        <span className="billing-icon"><Wallet size={20} /></span>
        <div><h2 id="billing-title">余额与充值</h2><p id="billing-description">当前余额 <strong>{money(balance)}</strong></p></div>
      </div>
      <button type="button" className="billing-close" aria-label="关闭余额与充值" onClick={close} disabled={busy}><X size={18} /></button>
    </header>
    <div className="billing-tabs" role="tablist" aria-label="账单">
      <button type="button" role="tab" disabled={busy} aria-selected={tab === 'recharge'} onClick={() => setTab('recharge')}>充值</button>
      <button type="button" role="tab" disabled={busy} aria-selected={tab === 'orders'} onClick={() => { setTab('orders'); void loadOrders().catch(issue => setError(issue.message)); }}>订单记录</button>
      {activeOrder && <button type="button" role="tab" disabled={busy} aria-selected={tab === 'pay'} onClick={() => setTab('pay')}>当前订单</button>}
    </div>
    <div className="billing-content">
      {error && <p className="billing-error" role="alert">{error}</p>}
      {loading ? <div className="billing-state" role="status"><LoaderCircle className="spin" size={20} />正在读取充值方式…</div> : <>
        {tab === 'recharge' && <form className="billing-form" onSubmit={createOrder}>
          {!checkout || checkout.balanceDisabled ? <p className="billing-state">当前暂不支持余额充值。</p> : <>
            <span className="billing-field-label">支付方式</span>
            {methods.length ? <div className="billing-methods" role="radiogroup" aria-label="支付方式">
              {methods.map(method => <label className="billing-method" key={method.id}>
                <input type="radio" name="billing-method" value={method.id} disabled={busy} checked={paymentType === method.id} onChange={() => selectMethod(method)} />
                <span className="billing-method-mark" aria-hidden="true" />
                <span>{method.name}</span>
                <small>{channelLabel(method)}</small>
              </label>)}
            </div> : <><p className="billing-hint">暂无可用的站内支付方式。</p><a className="billing-payment-link" href={checkout.purchaseUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />前往支付页面</a></>}
            {selectedMethod?.external ? <>
              <p className="billing-hint">该渠道需要在中转站选择金额并完成付款。</p>
              <a className="billing-payment-link" href={checkout.purchaseUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />前往支付页面</a>
            </> : selectedMethod && <>
            <label className="billing-field-label" htmlFor="billing-amount">充值金额</label>
            <div className="billing-amount-row"><span>{selectedMethod.cashInput ? 'CNY' : '额度'}</span>
              <input id="billing-amount" type="number" inputMode="decimal" min={lowerBound || undefined} max={upperBound || undefined}
                step="0.01" value={amount} readOnly={!!fixedAmounts.length} disabled={busy} onChange={event => setAmount(event.target.value)} aria-describedby="billing-limits" /></div>
            {suggestions.length > 0 && <div className="billing-suggestions" role="group" aria-label="快捷金额">
              {suggestions.map(value => <button type="button" key={value} disabled={busy} aria-pressed={amount === String(value)} onClick={() => setAmount(String(value))}>{value}</button>)}
            </div>}
            <p className="billing-limits" id="billing-limits" role="status">
              {!validAmount ? <>
              {lowerBound ? '最低 ' + money(lowerBound) : ''}
              {upperBound ? (lowerBound ? ' · ' : '') + '最高 ' + money(upperBound) : ''}
              </> : needsQuote ? currentQuote ? <>
                需支付 <strong>{paymentText(currentQuote)}</strong> · {currentQuote.credits.length === 1 ? `预计到账 ${money(currentQuote.credits[0])} 额度` : `微信到账 ${money(currentQuote.credits[0])} / Apple 到账 ${money(currentQuote.credits[1])} 额度`}
              </> : quoteError ? <>{quoteError} <button className="billing-secondary" type="button" onClick={() => setQuoteAttempt(n => n + 1)}>重新报价</button></> : '正在获取报价…'
                : checkout.hasBonus ? '最终付款金额和到账额度以订单为准' : `预计到账 ${money(amountValue * checkout.multiplier)} 额度`}
            </p>
            <div className="billing-submit-row">
              <span>{channelLabel(selectedMethod) === '扫码支付' ? '建单后扫码付款' : '建单后前往支付页面'}</span>
              <button className="billing-primary" type="submit" disabled={busy || !canCreate}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <ArrowUpRight size={16} />}
                {busy ? '正在创建…' : needsQuote ? '确认报价并建单' : '创建充值订单'}
              </button>
            </div>
            </>}
          </>}
        </form>}
        {tab === 'pay' && activeOrder && <section className="billing-order-view">
          <div className="billing-order-summary">
            <span>订单金额 <strong>{paymentText(activeOrder)}</strong></span>
            <span className={'billing-status is-' + String(activeOrder.status).toLowerCase()}>{pendingStatuses.has(activeOrder.status) ? <Clock3 size={14} /> : paidStatuses.has(activeOrder.status) ? <CheckCircle2 size={14} /> : null}{statusLabels[activeOrder.status] || activeOrder.status}</span>
          </div>
          {activeOrder.status === 'COMPLETED' && <p className="billing-hint" role="status">已到账 {money(activeOrder.amount)} 额度</p>}
          {['PAID', 'RECHARGING'].includes(activeOrder.status) && <p className="billing-hint">已付款，正在等待余额到账，请勿重复付款。</p>}
          {activeOrder.status === 'PENDING' && <>
          {qrImage && activeOrder.qrCode ? <div className="billing-qr"><img src={qrImage} alt="支付二维码" width="220" height="220" /><span><QrCode size={15} />使用支付应用扫码</span></div>
            : qrError && <p className="billing-hint">{qrError}</p>}
          {paymentUrl(activeOrder.paymentUrl) && <a className="billing-payment-link" href={paymentUrl(activeOrder.paymentUrl)} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} />打开支付页面
          </a>}
          {!qrImage && !paymentUrl(activeOrder.paymentUrl) && (!activeOrder.qrCode || qrError) &&
            <p className="billing-hint">暂无可用付款入口，请先到中转站核对当前订单，避免重复付款。</p>}
          </>}
          <div className="billing-order-actions">
            <button type="button" className="billing-secondary" onClick={() => void refreshOrder(activeOrder.id).catch(issue => setError(issue.message))} disabled={busy}>
              <RefreshCw size={15} />刷新状态
            </button>
            {activeOrder.outTradeNo && activeOrder.status === 'PENDING' && <button type="button" className="billing-secondary" onClick={verifyOrder} disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={15} /> : <CheckCircle2 size={15} />}核验付款
            </button>}
          </div>
        </section>}
        {tab === 'orders' && <section className="billing-orders" aria-label="余额充值订单">
          {!orders.length ? <p className="billing-state">暂无余额充值订单。</p> : orders.map(order => <button type="button" className="billing-order-row" key={order.id} onClick={() => void showOrder(order)}>
            <span><strong>{paymentText(order)}</strong><small>{order.createdAt ? new Date(order.createdAt).toLocaleString('zh-CN') : '余额充值'}</small></span>
            <span className={'billing-status is-' + String(order.status).toLowerCase()}>{statusLabels[order.status] || order.status}<ArrowUpRight size={14} /></span>
          </button>)}
        </section>}
      </>}
    </div>
  </dialog>, document.body);
}

export default BillingDialog;
