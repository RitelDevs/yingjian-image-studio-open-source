import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CircleDollarSign, Clock3, Image, RefreshCw, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import './admin-dashboard.css';

const eventNames = {
  image_request: '生图', chat_request: '会话', optimization_request: '专业优化',
  editor_request: '编辑台对话', balance_topup: '余额充值'
};
const statusNames = {
  queued: '排队中', running: '处理中', done: '已完成', partial: '部分完成',
  unknown: '待核对', failed: '失败', accepted: '已接收', PENDING: '待付款',
  PAID: '已付款', RECHARGING: '到账处理中', COMPLETED: '已到账',
  EXPIRED: '已过期', CANCELLED: '已取消', FAILED: '失败', REFUNDED: '已退款'
};
const currencyMoney = (cents, currency) => {
  if (cents == null || !Number.isFinite(Number(cents))) return '—';
  const amount = Number(cents) / 100;
  try { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(amount); }
  catch { return amount.toFixed(2) + (currency ? ' ' + currency : ''); }
};
const costNumber = value => Number.isFinite(Number(value)) ? Number(value).toFixed(4) : '—';

function typeTotal(types, names) {
  return (types || []).filter(row => names.includes(row.eventType)).reduce((total, row) => total + Number(row.requests || 0), 0);
}

function daySeries(byDay, days, end) {
  const rows = new Map();
  for (const row of byDay || []) {
    if (!rows.has(row.day)) rows.set(row.day, { images: 0, conversations: 0 });
    const item = rows.get(row.day);
    if (row.eventType === 'image_request') item.images += Number(row.images || 0);
    if (['chat_request', 'optimization_request', 'editor_request'].includes(row.eventType)) item.conversations += Number(row.requests || 0);
  }
  const lastDay = new Date(end || Date.now());
  lastDay.setUTCHours(0, 0, 0, 0);
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(lastDay.getTime() - (days - 1 - index) * 86400000);
    const day = date.toISOString().slice(0, 10);
    return { day, ...rows.get(day) || { images: 0, conversations: 0 } };
  });
}

function AdminDashboard({ call, onForbidden }) {
  const requestId = useRef(0);
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true); setError(''); setData(null);
    try {
      const report = await call('/api/admin/usage?days=' + days);
      if (current === requestId.current) setData(report);
    } catch (issue) {
      if (current !== requestId.current) return;
      if (issue.status === 403) onForbidden(false);
      else setError(issue.message || '统计信息暂时无法读取。');
    } finally { if (current === requestId.current) setLoading(false); }
  }, [call, days, onForbidden]);
  useEffect(() => { void load(); return () => { requestId.current++; }; }, [load]);

  const local = data?.local;
  const types = local?.types || [];
  const imageCount = types.filter(row => row.eventType === 'image_request').reduce((sum, row) => sum + Number(row.images || 0), 0);
  const conversations = typeTotal(types, ['chat_request', 'optimization_request', 'editor_request']);
  const editorRequests = typeTotal(types, ['editor_request']);
  const topupGroups = local?.topups || [];
  const creditedCents = topupGroups.reduce((sum, row) => row.status === 'COMPLETED' ? sum + Number(row.creditedCents || 0) : sum, 0);
  const series = useMemo(() => daySeries(local?.byDay, days, local?.to), [local, days]);
  const maxDaily = Math.max(1, ...series.map(row => row.images + row.conversations));
  const upstream = data?.upstream;

  return <main className="admin-dashboard" aria-labelledby="admin-heading" aria-busy={loading}>
    <div className="admin-heading-row">
      <div>
        <div className="admin-kicker"><ShieldCheck size={15} /> 管理后台</div>
        <h1 id="admin-heading">使用与充值</h1>
        <p>站内请求、充值与中转成本</p>
      </div>
      <div className="admin-toolbar">
        <div className="admin-period" role="group" aria-label="统计周期">
          {[7, 30, 90].map(value => <button type="button" key={value} aria-pressed={days === value} onClick={() => setDays(value)}>{value} 天</button>)}
        </div>
        <button type="button" className="admin-refresh" title="刷新统计" aria-label="刷新统计" onClick={() => void load()} disabled={loading}><RefreshCw size={16} className={loading ? 'admin-spin' : ''} /></button>
      </div>
    </div>

    {error && <div className="admin-error" role="alert"><span>{error}</span><button type="button" onClick={() => void load()}>重试</button></div>}
    <section className="admin-metrics" aria-label="关键统计">
      <article className="admin-metric"><span className="admin-metric-icon"><Image size={17} /></span><span>生成图片</span><strong>{local ? imageCount.toLocaleString('zh-CN') : '—'}</strong><small>按提交张数统计</small></article>
      <article className="admin-metric"><span className="admin-metric-icon"><Sparkles size={17} /></span><span>会话与优化</span><strong>{local ? conversations.toLocaleString('zh-CN') : '—'}</strong><small>含 {editorRequests.toLocaleString('zh-CN')} 次编辑台对话</small></article>
      <article className="admin-metric"><span className="admin-metric-icon"><Wallet size={17} /></span><span>已到账额度</span><strong>{local ? (creditedCents / 100).toFixed(2) : '—'}</strong><small>本期在本站创建并到账</small></article>
      <article className="admin-metric admin-metric-cost"><span className="admin-metric-icon"><CircleDollarSign size={17} /></span><span>中转今日实际成本</span><strong>{upstream?.available ? costNumber(upstream.todayActualCost) : '—'}</strong><small>{upstream?.available ? `累计 ${costNumber(upstream.totalActualCost)}` : '中转成本数据暂不可用'}</small></article>
    </section>

    <section className="admin-section admin-trend-section" aria-labelledby="admin-trend-title">
      <div className="admin-section-heading"><div><h2 id="admin-trend-title">请求趋势</h2><p>按 UTC 自然日统计，图片按提交张数，会话按请求数</p></div><div className="admin-legend"><span><i className="legend-image" />生成图片</span><span><i className="legend-chat" />会话与优化</span></div></div>
      {local && (imageCount || conversations) ? <div className="admin-chart" style={{ '--admin-chart-count': days }} role="img" aria-label={`${days} 天内每日生成图片和会话请求趋势`}>
        {series.map((row, index) => <div className="admin-chart-column" key={row.day} title={`${row.day} · 图片 ${row.images} 张 · 会话 ${row.conversations} 次`}>
          <span className="admin-bar-stack" style={{ '--image-height': `${row.images / maxDaily * 100}%`, '--chat-height': `${row.conversations / maxDaily * 100}%` }}><i /><b /></span>
          {(days <= 7 || index === 0 || index === Math.floor((series.length - 1) / 2) || index === series.length - 1) && <small>{row.day.slice(5)}</small>}
        </div>)}
      </div> : <div className="admin-empty"><Activity size={18} />{loading ? '正在读取统计…' : '本期暂无生图或会话请求'}</div>}
    </section>

    <div className="admin-lower-grid">
      <section className="admin-section" aria-labelledby="admin-models-title">
        <div className="admin-section-heading"><div><h2 id="admin-models-title">模型使用</h2><p>按站内接受的请求记录</p></div></div>
        {local?.byModel?.length ? <div className="admin-model-list">{local.byModel.map((row, index) => <div className="admin-model-row" key={`${row.model}-${row.eventType}`}>
          <span className="admin-model-rank">{String(index + 1).padStart(2, '0')}</span><span className="admin-model-name"><strong>{row.model}</strong><small>{eventNames[row.eventType] || row.eventType}</small></span>
          <span className="admin-model-count">{row.eventType === 'image_request' ? `${Number(row.images || 0).toLocaleString('zh-CN')} 张` : `${Number(row.requests || 0).toLocaleString('zh-CN')} 次`}</span>
        </div>)}</div> : <div className="admin-empty">暂无模型请求记录</div>}
      </section>

      <section className="admin-section" aria-labelledby="admin-topups-title">
        <div className="admin-section-heading"><div><h2 id="admin-topups-title">充值订单</h2><p>金额按原支付币种分组</p></div></div>
        {topupGroups.length ? <div className="admin-topup-list">{topupGroups.map(row => <div className="admin-topup-row" key={`${row.currency}-${row.status}`}>
          <span><strong>{currencyMoney(row.paidCents, row.currency)}</strong><small>{Number(row.orders)} 笔 · {statusNames[row.status] || row.status}</small></span>
          {row.status === 'COMPLETED' && <b>到账 {(row.creditedCents / 100).toFixed(2)} 额度</b>}
        </div>)}</div> : <div className="admin-empty"><Clock3 size={17} />暂无充值订单记录</div>}
      </section>
    </div>

    <section className="admin-section admin-recent-section" aria-labelledby="admin-recent-title">
      <div className="admin-section-heading"><div><h2 id="admin-recent-title">最近事件</h2><p>仅显示内部账号 ID，不含提示词和邮箱</p></div><span className="admin-event-count">{local?.recent?.length || 0} 条</span></div>
      {local?.recent?.length ? <div className="admin-table-scroll"><table className="admin-event-table"><thead><tr><th>时间</th><th>事件</th><th>账号 ID</th><th>模型 / 分组</th><th>数量 / 金额</th><th>状态</th></tr></thead><tbody>
        {local.recent.map((row, index) => <tr key={`${row.eventType}-${row.createdAt}-${index}`}>
          <td>{new Date(row.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
          <td>{eventNames[row.eventType] || row.eventType}</td><td className="admin-id">{row.userId}</td>
          <td>{row.model || (row.groupId ? `分组 ${row.groupId}` : '—')}</td>
          <td>{row.eventType === 'balance_topup' ? currencyMoney(row.amountCents, row.currency) : row.eventType === 'image_request' ? `${row.quantity} 张` : '1 次'}</td>
          <td><span className={`admin-status admin-status-${String(row.status).toLowerCase()}`}>{statusNames[row.status] || row.status}</span></td>
        </tr>)}
      </tbody></table></div> : <div className="admin-empty">{loading ? '正在读取事件…' : '暂无事件'}</div>}
    </section>

    <p className="admin-footnote">成本数据来自中转站对映间关联 API Key 的统计。若这些 Key 也在其他渠道使用，成本会包含站外请求。本站事件从启用后累计。充值按本站建单时间统计，状态以最近一次查询为准。</p>
  </main>;
}

export default AdminDashboard;
