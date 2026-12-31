const PAGE_SIZE = 200;

// Two tabs over the same table machinery. 'active' = products still firing
// out_of_stock_view; 'recovered' = the ones the server's recency gate dropped,
// i.e. presumed back in stock, with how long they were out of stock.
// Each keeps its own sort/page so switching tabs doesn't reset the other.
const VIEWS = {
  active: {
    endpoint: 'api/products',
    exportView: 'active',
    tableWrap: 'activeTableWrap',
    body: 'productsBody',
    table: 'productsTable',
    tab: 'tabActive',
    count: 'tabActiveCount',
    cols: 8,
    usesDateRange: true,
  },
  recovered: {
    endpoint: 'api/back-in-stock',
    exportView: 'back_in_stock',
    tableWrap: 'recoveredTableWrap',
    body: 'recoveredBody',
    table: 'recoveredTable',
    tab: 'tabRecovered',
    count: 'tabRecoveredCount',
    cols: 8,
    // The back-in-stock figures default to all synced data, not the toolbar
    // range (a finished outage can sit entirely outside it), so the active
    // report's date inputs are hidden on this tab rather than silently
    // ignored. This tab gets its own range instead (oos_start/oos_end): set
    // it and every figure is counted inside those dates only.
    usesDateRange: false,
    usesOosWindow: true,
  },
  // Partners ranked by how many different products they have out of stock.
  partners: {
    endpoint: 'api/partner-ranking',
    exportView: 'partners',
    tableWrap: 'partnersTableWrap',
    body: 'partnersBody',
    table: 'partnersTable',
    tab: 'tabPartners',
    count: 'tabPartnersCount',
    cols: 8,
    usesDateRange: true,
    hidesPartnerFilter: true,
  },
  // Out-of-stock best sellers, grouped by category (order fixed by the server).
  bestsellers: {
    endpoint: 'api/oos-bestsellers',
    exportView: 'bestsellers',
    tableWrap: 'bestTableWrap',
    body: 'bestBody',
    table: 'bestTable',
    tab: 'tabBest',
    count: 'tabBestCount',
    cols: 7,
    usesDateRange: true,
  },
  // Every out-of-stock Partner Central product; rows with sales are highlighted.
  pcoos: {
    endpoint: 'api/pc-oos',
    exportView: 'pc_oos',
    tableWrap: 'pcTableWrap',
    body: 'pcBody',
    table: 'pcTable',
    tab: 'tabPc',
    count: 'tabPcCount',
    cols: 7,
    usesDateRange: true,
    hidesSourceFilter: true,
  },
};

const state = {
  view: 'active',
  active: { items: [], offset: 0, total: 0, sort: 'oos_views', dir: 'desc', meta: null },
  recovered: { items: [], offset: 0, total: 0, sort: 'days_oos', dir: 'desc', meta: null },
  partners: { items: [], offset: 0, total: 0, sort: 'products', dir: 'desc', meta: null },
  bestsellers: { items: [], offset: 0, total: 0, sort: 'units_sold', dir: 'desc', meta: null },
  pcoos: { items: [], offset: 0, total: 0, sort: 'units_sold', dir: 'desc', meta: null },
};

const el = (id) => document.getElementById(id);
const cfg = () => VIEWS[state.view];
const vs = () => state[state.view];

async function fetchJSON(url) {
  const delays = [500, 1500];
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        const error = new Error(`Server returned ${response.status}. Please try again.`);
        error.retryable = response.status >= 500;
        throw error;
      }
      if (!(response.headers.get('content-type') || '').includes('application/json')) {
        const error = new Error('Server returned an unexpected response. Please try again.');
        error.retryable = true;
        throw error;
      }
      return await response.json();
    } catch (error) {
      if (attempt >= delays.length || error.retryable === false) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

function defaultDates() {
  const end = new Date(); end.setDate(end.getDate() - 1);
  const start = new Date(end); start.setDate(start.getDate() - 29);
  const fmt = (d) => d.toISOString().split('T')[0];
  el('startDate').value = fmt(start);
  el('endDate').value = fmt(end);
}

async function loadFilters() {
  const [cats, partners, partnerNames] = await Promise.all([
    fetchJSON('api/categories'),
    fetchJSON('api/partners'),
    fetchJSON('api/partner-names').catch(() => ({})),
  ]);
  // Rebuilt, not appended to: loadFilters() also runs after a GA4 refresh,
  // and appending there duplicated every category/partner in the dropdowns.
  // The current selection is preserved if the new data still contains it.
  fillSelect(el('categoryFilter'), cats, 'All categories');
  fillSelect(el('partnerFilter'), partners, 'All partners', (v) => (partnerNames[v] ? `${partnerNames[v]} (${v})` : v));
}

function fillSelect(sel, values, allLabel, labelOf = (v) => v) {
  const previous = sel.value;
  sel.innerHTML = '';
  const all = document.createElement('option');
  all.value = ''; all.textContent = allLabel;
  sel.appendChild(all);
  values.forEach(v => {
    const opt = document.createElement('option');
    opt.value = v; opt.textContent = labelOf(v);
    sel.appendChild(opt);
  });
  sel.value = values.includes(previous) ? previous : '';
}

async function loadStatus() {
  const s = await fetchJSON('api/status');
  const text = el('statusText');
  if (!s || !s.products) {
    text.textContent = 'No data yet — click "Refresh Data" (top right) to pull the latest out-of-stock events.';
    el('topbarHint').textContent = 'no data yet';
    return;
  }
  text.textContent = `${s.products} products tracked (${s.active_products} active in the last ${s.recency_days} day${s.recency_days === 1 ? '' : 's'}) · data ${s.min_date} → ${s.max_date} · last refreshed ${s.last_updated || '—'}`;
  el('topbarHint').textContent = s.max_date ? `data through ${s.max_date}` : '';
}

// Cache readout next to the status line: whether these rows came from the
// server's in-process cache or a cold SQLite rollup (~2.5s on a full month),
// so a slow filter change is explainable rather than looking broken.
function renderCachePill(meta, loading) {
  const pill = el('cachePill');
  pill.classList.remove('is-cached', 'is-fresh', 'is-loading');
  if (loading) {
    pill.hidden = false;
    pill.classList.add('is-loading');
    pill.textContent = '⏳ filtering…';
    return;
  }
  if (!meta || meta.cached === undefined) { pill.hidden = true; return; }
  pill.hidden = false;
  const ms = meta.query_ms;
  const time = ms === undefined ? '' : ms < 1000 ? ` (${Math.round(ms)} ms)` : ` (${(ms / 1000).toFixed(1)} s)`;
  pill.classList.add(meta.cached ? 'is-cached' : 'is-fresh');
  pill.textContent = meta.cached ? `⚡ cached${time}` : `🗄 fresh query${time}`;
  pill.title = meta.cached
    ? 'Served from the server cache. It is cleared automatically whenever you click Refresh Data.'
    : 'Computed from SQLite just now, then cached for the next time these filters are used.';
}

// The recency gate is applied server-side to every view and to the export;
// this explains why a product the user expected to see isn't listed (active
// tab), or why it's listed as recovered (back-in-stock tab).
function renderRecencyNote(r) {
  const note = el('recencyNote');
  vs().meta = r || null;
  if (!r) { note.hidden = true; return; }
  note.hidden = false;
  note.classList.toggle('recency-stale', !!r.data_stale);
  note.classList.toggle('recency-recovered', state.view === 'recovered' && !r.data_stale);

  if (state.view === 'recovered') {
    const stale = r.data_stale
      ? ` ⚠️ Latest synced data is ${r.latest_data_date}, older than the cutoff — so every product looks recovered because the data stopped, not because stock came back. Click “Refresh Data”.`
      : '';
    // Say plainly which dates the figures cover — a set range means the
    // numbers are counted inside it only, not across all synced data.
    const ranged = !!(r.oos_start || r.oos_end);
    const scope = ranged
      ? `counted <strong>only between ${r.oos_start || 'the earliest synced date'} and ${r.oos_end || 'the latest synced date'}</strong> (an outage running past either edge is trimmed to these dates)`
      : 'counted across <strong>all synced dates</strong>';
    const backNote = ranged
      ? ` <strong>Back In Stock</strong> is the exception — always measured from the product's real last out-of-stock hit, not the last one in the range.`
      : '';
    note.innerHTML = `✅ <strong>Products that stopped going out of stock</strong> — no out-of-stock hit since <strong>${r.cutoff}</strong> (last ${r.days} day${r.days === 1 ? '' : 's'}), so they're presumed back in stock. <strong>Days OOS</strong> (days that fired at least one event), <strong>OOS Span</strong> (first→last calendar gap) and <strong>OOS Views</strong> are ${scope} — a GA4-visit proxy, not an inventory feed.${backNote}${stale}`;
    return;
  }

  const hidden = r.hidden_stale
    ? ` ${r.hidden_stale.toLocaleString()} product${r.hidden_stale === 1 ? '' : 's'} with hits inside the date range ${r.hidden_stale === 1 ? 'was' : 'were'} hidden as no longer active — see the “Back in stock” tab.`
    : '';
  const stale = r.data_stale
    ? ` ⚠️ Latest synced data is ${r.latest_data_date}, older than the cutoff — click “Refresh Data” to pull the newest GA4 days.`
    : '';
  note.innerHTML = `🕒 <strong>Showing only still-active products</strong> — at least one out-of-stock hit on or after <strong>${r.cutoff}</strong> (last ${r.days} day${r.days === 1 ? '' : 's'}, counted back from today).${hidden}${stale}`;
}

function buildFilterParams(view = state.view) {
  const params = new URLSearchParams();
  if (VIEWS[view].usesDateRange) {
    if (el('startDate').value) params.set('start', el('startDate').value);
    if (el('endDate').value) params.set('end', el('endDate').value);
  }
  if (VIEWS[view].usesOosWindow) {
    if (el('oosStartDate').value) params.set('oos_start', el('oosStartDate').value);
    if (el('oosEndDate').value) params.set('oos_end', el('oosEndDate').value);
  }
  if (el('categoryFilter').value) params.set('category', el('categoryFilter').value);
  if (el('partnerFilter').value && !VIEWS[view].hidesPartnerFilter) params.set('partner', el('partnerFilter').value);
  if (el('sourceFilter').value) params.set('source', el('sourceFilter').value);
  if (el('keyFilter').value) params.set('key_only', '1');
  if (el('searchBox').value.trim()) params.set('q', el('searchBox').value.trim());
  params.set('sort', state[view].sort);
  params.set('dir', state[view].dir);
  return params;
}

function buildQuery() {
  const params = buildFilterParams();
  params.set('limit', PAGE_SIZE);
  params.set('offset', vs().offset);
  return params.toString();
}

// Monotonic request id. Filters auto-apply, so a user can change two of them
// inside one 2-second query; without this the slower first response could land
// last and paint rows that don't match the filters on screen.
let loadSeq = 0;

async function loadProducts(resetPage = true) {
  const view = state.view;
  if (resetPage) state[view].offset = 0;
  const seq = ++loadSeq;
  const body = el(cfg().body);
  body.innerHTML = `<tr><td colspan="${cfg().cols}" class="empty-state">Loading…</td></tr>`;
  renderCachePill(null, true);
  let data;
  try {
    data = await fetchJSON(`${cfg().endpoint}?${buildQuery()}`);
  } catch (e) {
    if (seq !== loadSeq) return;
    renderCachePill(null, false);
    body.innerHTML = `<tr><td colspan="${cfg().cols}" class="empty-state">Could not load products: ${escapeHtml(e.message)}</td></tr>`;
    return;
  }
  // A newer filter change already fired - that request owns the table now.
  if (seq !== loadSeq) return;
  state[view].items = data.items || [];
  state[view].total = data.count || 0;
  if (view === 'pcoos') {
    el('pcSummary').innerHTML = `<span class="pc-key"></span> <strong>${(data.with_sales || 0).toLocaleString()}</strong> of ${(data.count || 0).toLocaleString()} out-of-stock Partner Central products have sales in the last 90 days. They are highlighted and listed first.`;
  }
  renderRecencyNote(data.recency);
  renderCachePill(data.recency, false);
  renderTable();
  renderPagination();
  renderTabCounts();
  // The recovered badge scans all historical outages. Load it when that tab
  // is opened; the initial page only needs the selected 30-day active data.
  if (view === 'recovered') loadOtherTabCount();
  else el(VIEWS.recovered.count).textContent = '—';
}

function renderTabCounts() {
  el(cfg().count).textContent = vs().total.toLocaleString();
}

// Badge for the tab you're NOT on. Hitting that tab's real endpoint would
// re-run its whole per-product rollup (seconds, on a real month of data)
// just to read one number, so there's a dedicated count-only endpoint that
// both badges come from instead.
let countSeq = 0;

async function loadOtherTabCount() {
  const other = state.view === 'active' ? 'recovered' : 'active';
  const seq = ++countSeq;
  try {
    const params = new URLSearchParams();
    if (el('startDate').value) params.set('start', el('startDate').value);
    if (el('endDate').value) params.set('end', el('endDate').value);
    if (el('categoryFilter').value) params.set('category', el('categoryFilter').value);
    if (el('partnerFilter').value) params.set('partner', el('partnerFilter').value);
    if (el('sourceFilter').value) params.set('source', el('sourceFilter').value);
    if (el('keyFilter').value) params.set('key_only', '1');
    if (el('searchBox').value.trim()) params.set('q', el('searchBox').value.trim());
    // Sent regardless of which tab is open: the server only applies the OOS
    // window to the recovered count, so the badge matches that tab's rows.
    if (el('oosStartDate').value) params.set('oos_start', el('oosStartDate').value);
    if (el('oosEndDate').value) params.set('oos_end', el('oosEndDate').value);
    params.set('need', other);  // skip the half this page already knows exactly
    const counts = await fetchJSON(`api/tab-counts?${params.toString()}`);
    if (seq !== countSeq) return;  // superseded by a newer filter change
    state[other].total = counts[other] || 0;
    el(VIEWS[other].count).textContent = state[other].total.toLocaleString();
  } catch (e) {
    if (seq !== countSeq) return;
    el(VIEWS[other].count).textContent = '—';
  }
}

function renderPagination() {
  const el2 = el('pagination');
  const v = vs();
  if (v.total === 0) { el2.innerHTML = ''; return; }
  const start = v.offset + 1;
  const end = Math.min(v.offset + PAGE_SIZE, v.total);
  el2.innerHTML = `
    <button class="btn btn-secondary" id="prevPage" ${v.offset === 0 ? 'disabled' : ''}>← Previous</button>
    <span>${start}–${end} of ${v.total.toLocaleString()}</span>
    <button class="btn btn-secondary" id="nextPage" ${end >= v.total ? 'disabled' : ''}>Next →</button>
  `;
  const prev = document.getElementById('prevPage');
  const next = document.getElementById('nextPage');
  if (prev) prev.addEventListener('click', () => { vs().offset = Math.max(0, vs().offset - PAGE_SIZE); loadProducts(false); });
  if (next) next.addEventListener('click', () => { vs().offset += PAGE_SIZE; loadProducts(false); });
}

function emptyMessage() {
  const m = vs().meta;
  if (state.view === 'recovered') {
    const hasWindow = !!(el('oosStartDate').value || el('oosEndDate').value);
    if (hasWindow) {
      return `No recovered products had an out-of-stock day between ${el('oosStartDate').value || 'the earliest synced date'} and ${el('oosEndDate').value || 'the latest synced date'}. Widen the OOS date range or clear it.`;
    }
    return m
      ? `No products have gone quiet. Everything tracked still fired an out-of-stock hit on or after ${m.cutoff}.`
      : 'No recovered products match these filters.';
  }
  const gate = m
    ? ` Products with no out-of-stock hits since ${m.cutoff} (last ${m.days} day${m.days === 1 ? '' : 's'}) are excluded — see the “Back in stock” tab.`
    : '';
  return `No products match these filters.${gate}`;
}

function renderTable() {
  const body = el(cfg().body);
  const items = vs().items;
  if (items.length === 0) {
    body.innerHTML = `<tr><td colspan="${cfg().cols}" class="empty-state">${escapeHtml(emptyMessage())}</td></tr>`;
    return;
  }
  const rowOf = { active: activeRow, recovered: recoveredRow, partners: partnerRow, bestsellers: bestRow, pcoos: pcRow }[state.view];
  body.innerHTML = items.map(rowOf).join('');

  body.querySelectorAll('tr[data-code]').forEach(row => {
    row.addEventListener('click', () => openTrend(row.dataset.code));
  });
  // A partner row opens and closes that partner's best sellers underneath it.
  body.querySelectorAll('tr[data-partner]').forEach(row => {
    row.addEventListener('click', () => {
      const open = row.classList.toggle('open');
      body.querySelectorAll(`tr[data-of="${row.dataset.partner}"]`).forEach(sub => { sub.hidden = !open; });
    });
  });
  body.querySelectorAll('[data-all-of]').forEach(link => {
    link.addEventListener('click', () => {
      el('partnerFilter').value = link.dataset.allOf;
      state.pcoos.offset = 0;
      switchView('pcoos');
    });
  });
}

// A heading row is added wherever the category changes.
function bestRow(item, index, items) {
  const heading = index === 0 || items[index - 1].group !== item.group
    ? `<tr class="group-row"><td colspan="7">${escapeHtml(item.group)} <span class="muted-note">${item.group_oos_sellers.toLocaleString()} selling product${item.group_oos_sellers === 1 ? '' : 's'} out of stock</span></td></tr>`
    : '';
  return `${heading}
    <tr data-code="${escapeAttr(item.product_code)}">
      <td class="num">${item.rank}</td>
      <td class="pc-code">${escapeHtml(item.product_code)}</td>
      <td>${escapeHtml(item.product_name || '—')}</td>
      <td>${item.partner_code ? `<span class="partner-badge" title="${escapeAttr(item.partner_code)}">${escapeHtml(item.partner_name || item.partner_code)}</span>` : '—'}</td>
      <td class="num days-oos-strong">${item.units_sold.toLocaleString()}</td>
      <td class="num">${item.days_oos}</td>
      <td class="num">${item.oos_views.toLocaleString()}</td>
    </tr>
  `;
}

function pcRow(item) {
  return `
    <tr data-code="${escapeAttr(item.product_code)}" class="${item.units_sold > 0 ? 'has-sales' : ''}">
      <td class="pc-code">${escapeHtml(item.product_code)}</td>
      <td>${escapeHtml(item.product_name || '—')}</td>
      <td>${item.partner_code ? `<span class="partner-badge" title="${escapeAttr(item.partner_code)}">${escapeHtml(item.partner_name || item.partner_code)}</span>` : '—'}</td>
      <td>${item.category ? `<span class="category-badge">${escapeHtml(item.category)}</span>` : '—'}</td>
      <td class="num">${item.units_sold > 0 ? `<strong>${item.units_sold.toLocaleString()}</strong>` : '—'}</td>
      <td class="num">${item.days_oos}</td>
      <td class="num">${item.oos_views.toLocaleString()}</td>
    </tr>
  `;
}

function partnerRow(item) {
  const code = escapeAttr(item.partner_code);
  const top = item.top_sellers[0];
  const sellers = item.top_sellers.map(s => `
    <tr class="sub-row" data-of="${code}" data-code="${escapeAttr(s.product_code)}" hidden>
      <td></td>
      <td colspan="3">${escapeHtml(s.product_name || '—')}</td>
      <td class="pc-code">${escapeHtml(s.product_code)}</td>
      <td class="num"><strong>${s.units_sold.toLocaleString()}</strong></td>
      <td class="num">${s.days_oos}</td>
      <td class="num">${s.oos_views.toLocaleString()}</td>
    </tr>`).join('');
  return `
    <tr data-partner="${code}" title="Show this partner's best sellers that are out of stock">
      <td class="num">${item.rank}</td>
      <td>${escapeHtml(item.partner_name || item.partner_code)} <span class="muted-note">${item.partner_name ? escapeHtml(item.partner_code) : ''}</span></td>
      <td class="num days-oos-strong">${item.products.toLocaleString()}</td>
      <td class="num">${item.share}%</td>
      <td>${top ? escapeHtml(top.product_name || top.product_code) : '<span class="muted-note">no sales</span>'}</td>
      <td class="num">${item.units_sold ? item.units_sold.toLocaleString() : '—'}</td>
      <td class="num">${item.avg_days_oos}</td>
      <td class="num">${item.oos_views.toLocaleString()}</td>
    </tr>
    ${sellers}
    <tr class="sub-row" data-of="${code}" hidden>
      <td></td>
      <td colspan="7"><span class="muted-note">${item.with_sales ? `Top ${item.top_sellers.length} of ${item.with_sales.toLocaleString()} out-of-stock products with sales.` : 'None of their out-of-stock products sold in the last 90 days.'}</span>
        <button class="btn btn-link" type="button" data-all-of="${code}">See all their products →</button></td>
    </tr>
  `;
}

function activeRow(item) {
  return `
    <tr data-code="${escapeAttr(item.product_code)}">
      <td class="pc-code">${escapeHtml(item.product_code)}</td>
      <td>${escapeHtml(item.product_name || '—')}</td>
      <td>${item.partner_code ? `<span class="partner-badge" title="${escapeAttr(item.partner_code)}">${escapeHtml(item.partner_name || item.partner_code)}</span>` : '—'}</td>
      <td>${item.category ? `<span class="category-badge">${escapeHtml(item.category)}</span>` : '—'}</td>
      <td class="num">${item.oos_views.toLocaleString()}</td>
      <td class="num">${item.days_oos}</td>
      <td class="num"><span class="muted-note">${item.oos_span_days}d</span></td>
    </tr>
  `;
}

function recoveredRow(item) {
  const back = item.days_since_last_oos;
  // "~" because the gate works off daily buckets with GA4's own reporting
  // lag behind them, so this is accurate to a day or two at best.
  const backLabel = back === null || back === undefined
    ? '—'
    : `<span class="recovered-badge">~${back}d</span>`;
  return `
    <tr data-code="${escapeAttr(item.product_code)}">
      <td class="pc-code">${escapeHtml(item.product_code)}</td>
      <td>${escapeHtml(item.product_name || '—')}</td>
      <td>${item.partner_code ? `<span class="partner-badge" title="${escapeAttr(item.partner_code)}">${escapeHtml(item.partner_name || item.partner_code)}</span>` : '—'}</td>
      <td>${item.category ? `<span class="category-badge">${escapeHtml(item.category)}</span>` : '—'}</td>
      <td class="num days-oos-strong">${item.days_oos}</td>
      <td class="num"><span class="muted-note">${item.oos_span_days}d</span></td>
      <td class="num">${item.oos_views.toLocaleString()}</td>
      <td class="num">${backLabel}</td>
    </tr>
  `;
}

function renderSortIndicators() {
  const table = el(cfg().table);
  table.querySelectorAll('th.sortable').forEach(th => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (th.dataset.sort === vs().sort) {
      th.classList.add(vs().dir === 'asc' ? 'sort-asc' : 'sort-desc');
    }
  });
}

// Delegated so both tables' headers share one handler and sort the view
// they belong to.
['productsTable', 'recoveredTable', 'partnersTable'].forEach(tableId => {
  el(tableId).querySelectorAll('th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      const v = vs();
      if (v.sort === key) {
        v.dir = v.dir === 'asc' ? 'desc' : 'asc';
      } else {
        v.sort = key;
        v.dir = 'desc';
      }
      renderSortIndicators();
      loadProducts();
    });
  });
});

function switchView(view) {
  if (!VIEWS[view] || view === state.view) return;
  state.view = view;
  Object.entries(VIEWS).forEach(([name, c]) => {
    const isCurrent = name === view;
    el(c.tableWrap).hidden = !isCurrent;
    el(c.tab).classList.toggle('active', isCurrent);
    el(c.tab).setAttribute('aria-selected', String(isCurrent));
  });
  // Each tab shows only the date control that means something on it (see
  // VIEWS above): the hit-counting range on the active report, the outage
  // window on back-in-stock.
  el('dateFilterGroup').hidden = !cfg().usesDateRange;
  el('oosWindowFilterGroup').hidden = !cfg().usesOosWindow;
  el('partnerFilterGroup').hidden = !!cfg().hidesPartnerFilter;
  el('sourceFilterGroup').hidden = !!cfg().hidesSourceFilter;
  renderSortIndicators();
  loadProducts(false);
}

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => switchView(tab.dataset.view));
});

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

// ─── Trend modal ───────────────────────────────────────────────

async function openTrend(productCode) {
  const modal = el('trendModal');
  modal.classList.add('open');
  el('trendTitle').textContent = 'Loading trend…';
  el('trendMeta').innerHTML = '';

  const data = await fetch(`api/trend/${encodeURIComponent(productCode)}?days=90`).then(r => r.json());
  if (data.detail) {
    el('trendTitle').textContent = 'Not found';
    return;
  }

  const sourceLabel = data.source_type === 'partner_central' ? 'Partner Central' : 'Ecommerce';
  el('trendTitle').textContent = data.product_name || data.product_code;
  // The chart window is capped (90 days), so say so when it doesn't cover the
  // product's whole first→last span - otherwise the bars silently disagree
  // with the First/Last OOS dates right above them.
  const charted = (data.series && data.series.length && data.series[0].date !== data.first_oos_date)
    ? `<span>Chart: <strong>last ${data.series.length} days</strong> to ${data.last_oos_date}</span>`
    : '';
  el('trendMeta').innerHTML = `
    <span>Code: <strong>${escapeHtml(data.product_code)}</strong></span>
    <span>Source: <strong>${sourceLabel}</strong></span>
    <span>Partner: <strong>${escapeHtml(data.partner_code || '—')}</strong></span>
    <span>Category: <strong>${escapeHtml(data.category || '—')}</strong></span>
    <span>Days OOS: <strong>${data.days_oos}</strong></span>
    <span>First/Last OOS: <strong>${data.first_oos_date || '—'} → ${data.last_oos_date || '—'}</strong></span>
    ${charted}
  `;

  drawTrend(data.series || []);
}

// One bar per calendar day: date on X, out-of-stock event count on Y. The
// series the API returns is zero-filled across the window, so every day gets
// its own slot and a quiet day shows as a gap instead of the old line's
// straight hop between two non-adjacent dates (08-01 → 08-10 read as
// consecutive). Kept as hand-drawn canvas to match the rest of the app — no
// chart library.
let trendBars = [];   // hit-test boxes for the hover readout
let trendSeries = [];

function drawTrend(series) {
  const canvas = el('trendCanvas');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 900;
  const h = 360;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  trendBars = [];
  trendSeries = series;

  if (series.length === 0) {
    ctx.fillStyle = '#86868b';
    ctx.font = '14px DM Sans, sans-serif';
    ctx.fillText('No out-of-stock events recorded for this product', 20, 30);
    return;
  }

  const padding = { top: 20, right: 20, bottom: 34, left: 44 };
  const chartW = w - padding.left - padding.right;
  const chartH = h - padding.top - padding.bottom;
  const maxVal = Math.max(...series.map(s => s.oos_views), 1);

  // Y gridlines + labels. Whole numbers only — these are event counts, so a
  // "2.5 events" tick would be nonsense; duplicates are skipped when the max
  // is smaller than the number of gridlines.
  const gridLines = Math.min(4, maxVal);
  ctx.font = '11px DM Sans, sans-serif';
  ctx.textAlign = 'right';
  const seen = new Set();
  for (let i = 0; i <= gridLines; i++) {
    const val = Math.round(maxVal - (maxVal / gridLines) * i);
    const y = padding.top + chartH - (val / maxVal) * chartH;
    ctx.strokeStyle = '#f2f2f7';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(w - padding.right, y);
    ctx.stroke();
    if (!seen.has(val)) {
      seen.add(val);
      ctx.fillStyle = '#86868b';
      ctx.fillText(val, padding.left - 8, y + 4);
    }
  }

  // Bars: slot per day, with a small gap, floored at 1px so a day with a
  // single event is still visible next to a 100-event spike.
  const slot = chartW / series.length;
  const gap = Math.min(4, Math.max(1, slot * 0.18));
  const barW = Math.max(1, slot - gap);
  const yFor = (val) => padding.top + chartH - (val / maxVal) * chartH;

  series.forEach((pt, i) => {
    const x = padding.left + slot * i + (slot - barW) / 2;
    const top = yFor(pt.oos_views);
    const barH = pt.oos_views > 0 ? Math.max(1, padding.top + chartH - top) : 0;
    trendBars.push({ x, w: barW, slotX: padding.left + slot * i, slotW: slot, top, pt });
    if (barH === 0) return;
    ctx.fillStyle = '#3d2166';
    if (barW > 3 && barH > 3) {
      const r = Math.min(3, barW / 2);
      ctx.beginPath();
      ctx.moveTo(x, padding.top + chartH);
      ctx.lineTo(x, top + r);
      ctx.quadraticCurveTo(x, top, x + r, top);
      ctx.lineTo(x + barW - r, top);
      ctx.quadraticCurveTo(x + barW, top, x + barW, top + r);
      ctx.lineTo(x + barW, padding.top + chartH);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(x, top, barW, barH);
    }
  });

  // Baseline, so zero days read as "nothing here" rather than a missing axis.
  ctx.strokeStyle = '#d2d2d7';
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top + chartH + 0.5);
  ctx.lineTo(w - padding.right, padding.top + chartH + 0.5);
  ctx.stroke();

  // X labels (sparse — one per ~8 slots, plus the last day). Min 40px apart,
  // or the forced last label overprints the one before it on a dense chart.
  ctx.fillStyle = '#86868b';
  ctx.font = '11px DM Sans, sans-serif';
  ctx.textAlign = 'center';
  const labelEvery = Math.max(1, Math.ceil(series.length / 8));
  let lastLabelX = -Infinity;
  series.forEach((pt, i) => {
    const isLast = i === series.length - 1;
    if (i % labelEvery !== 0 && !isLast) return;
    const x = padding.left + slot * i + slot / 2;
    if (x - lastLabelX < 40) {
      if (!isLast) return;
      // Drop the regular label this one would collide with, keep the last day.
      ctx.clearRect(lastLabelX - 24, h - 22, 48, 18);
    }
    ctx.fillText(pt.date.slice(5), x, h - 10);
    lastLabelX = x;
  });
}

// Hover readout: with up to 90 daily bars the exact date/count of one bar
// isn't readable off the axis, and the whole point of the chart is which day
// spiked.
function trendHover(e) {
  const canvas = el('trendCanvas');
  const tip = el('trendTooltip');
  if (!trendBars.length) { tip.hidden = true; return; }
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const bar = trendBars.find(b => x >= b.slotX && x < b.slotX + b.slotW);
  if (!bar) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.innerHTML = `<strong>${bar.pt.date}</strong><br>${bar.pt.oos_views.toLocaleString()} out-of-stock view${bar.pt.oos_views === 1 ? '' : 's'}`;
  const tipW = tip.offsetWidth;
  tip.style.left = `${Math.max(0, Math.min(rect.width - tipW, bar.slotX + bar.slotW / 2 - tipW / 2))}px`;
  tip.style.top = `${Math.max(0, (bar.pt.oos_views > 0 ? bar.top : rect.height - 60) - 48)}px`;
}

el('trendCanvas').addEventListener('mousemove', trendHover);
el('trendCanvas').addEventListener('mouseleave', () => { el('trendTooltip').hidden = true; });

el('modalClose').addEventListener('click', () => el('trendModal').classList.remove('open'));
el('trendModal').addEventListener('click', (e) => {
  if (e.target === el('trendModal')) el('trendModal').classList.remove('open');
});

// Filters auto-apply - there is no Apply button. Every select and date input
// re-queries as soon as it changes; the search box debounces so it doesn't
// re-query on every keystroke. The short debounce here just coalesces two
// changes made in quick succession (e.g. both ends of a date range) into one
// request instead of firing a throwaway query for the half-set state.
let filterDebounce;
function applyFilters() {
  clearTimeout(filterDebounce);
  filterDebounce = setTimeout(() => loadProducts(), 150);
}

['startDate', 'endDate', 'oosStartDate', 'oosEndDate',
 'categoryFilter', 'partnerFilter', 'sourceFilter', 'keyFilter'].forEach(id => {
  el(id).addEventListener('change', applyFilters);
  // Date pickers in Chrome fire `input` (not `change`) when the field is
  // cleared with the little ✕, which would otherwise leave the table showing
  // the old range.
  el(id).addEventListener('input', applyFilters);
});

// Date inputs can't be emptied from the keyboard in every browser, so the
// back-in-stock window needs an explicit way back to "all synced dates".
el('oosWindowClear').addEventListener('click', () => {
  if (!el('oosStartDate').value && !el('oosEndDate').value) return;
  el('oosStartDate').value = '';
  el('oosEndDate').value = '';
  loadProducts();
});

let searchDebounce;
el('searchBox').addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => loadProducts(), 400);
});
el('searchBox').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(searchDebounce); loadProducts(); }
});

// Pulls the last 30 days from GA4. This also clears the server-side cache,
// so the reload right after it is a cold (fresh) query by design.
//
// /api/refresh starts the pull in the background and returns right away -
// the pull itself (paginated GA4 calls) can run long enough to exceed
// Cloudflare's or the origin proxy's own timeout, which used to surface as
// a bare 502/524 here even on a refresh that finished successfully seconds
// later server-side. Polling /api/refresh/status instead of awaiting one
// long fetch sidesteps that: nothing times out the connection mid-pull
// because there's no single long-lived connection anymore.
async function pollRefreshStatus(btn) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    // A 502/524 (HTML body) while the server is busy is transient - keep
    // polling rather than aborting a refresh that is still running.
    let s;
    try {
      const r = await fetch('api/refresh/status');
      if (!r.ok) throw new Error(String(r.status));
      s = await r.json();
    } catch (_) {
      btn.textContent = '↻ Refreshing…';
      continue;
    }
    if (s.status === 'running') {
      btn.textContent = '↻ Refreshing…';
      continue;
    }
    if (s.status === 'error') {
      throw new Error(s.error || 'Unknown error');
    }
    return s.result;
  }
}

el('refreshBtn').addEventListener('click', async () => {
  const btn = el('refreshBtn');
  btn.disabled = true;
  btn.textContent = '↻ Starting…';
  try {
    const res = await fetch('api/refresh?days=30', { method: 'POST' });
    // fetch() doesn't throw on a 4xx/5xx, so a failed start (not the pull
    // itself - that's what pollRefreshStatus surfaces) used to look like a
    // successful refresh that simply changed nothing.
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.detail || `${res.status} ${res.statusText}`);
    }
    const started = await res.json();
    if (!started.ok) throw new Error(started.note || 'Could not start refresh');
    await pollRefreshStatus(btn);
    await loadProducts();
    await Promise.allSettled([loadFilters(), loadStatus()]);
  } catch (e) {
    alert('Refresh failed: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ Refresh Data';
  }
});

// Exports whichever tab is open, with that tab's filters and sort.
el('exportBtn').addEventListener('click', () => {
  const params = buildFilterParams();
  params.set('view', cfg().exportView);
  window.location.href = `api/export?${params.toString()}`;
});

(async function init() {
  defaultDates();
  renderSortIndicators();
  await loadProducts();
  await Promise.allSettled([loadFilters(), loadStatus()]);
})();
