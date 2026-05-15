(function () {
  /* ── DOM refs ─────────────────────────────────── */
  const sitesStrip   = document.getElementById('sites-strip');
  const datePills    = document.getElementById('date-pills');
  const errorBanner  = document.getElementById('error-banner');
  const granBadge    = document.getElementById('granularity-badge');
  const visitorsLbl  = document.getElementById('visitors-label');
  const metricToggle = document.getElementById('breakdown-metric-toggle');
  const devicesMetricBadge = document.getElementById('devices-metric-badge');
  const countriesMetricBadge = document.getElementById('countries-metric-badge');
  const customRange = document.getElementById('custom-range');
  const customStartInput = document.getElementById('custom-start');
  const customEndInput = document.getElementById('custom-end');
  const customApply = document.getElementById('custom-apply');
  const customClear = document.getElementById('custom-clear');
  const autoRefreshStatus = document.getElementById('auto-refresh-status');
  const lastUpdated = document.getElementById('last-updated');

  const STATE_KEY = 'cloudflare-analytics-dash-state';
  const AUTO_REFRESH_MS = 30 * 1000;

  let selectedHost = '';
  let selectedDays = 7;
  let selectedRange = 'preset';
  let allTimeStart = '2024-01-01';
  let customStart = '';
  let customEnd = '';
  let todayDate = '';
  let breakdownMetric = 'visitors';
  let timeseriesChart = null;
  let countriesChart  = null;
  let browsersChart   = null;
  let osChart         = null;
  let autoRefreshTimer = null;
  let hostsRequestId = 0;
  let dashboardRequestId = 0;
  const dashCache = new Map();
  const CACHE_TTL = 60 * 1000;

  /* ── Palette (Aurora) ─────────────────────────── */
  const C = {
    cyan:    '#2EC4A0',
    cyanDim: 'rgba(46,196,160,0.25)',
    amber:   '#9B7BDE',
    rose:    '#E8879E',
    indigo:  '#E0C85A',
    slate:   '#3b4563',
    teal:    '#2EC4A0',
    violet:  '#9B7BDE',
    sky:     '#E8879E',
  };
  const pieColors = [C.cyan, C.amber, C.rose, C.indigo, C.teal, C.violet, C.sky, C.slate];

  /* ── Helpers ──────────────────────────────────── */
  function fmt(n) {
    if (n == null) return '—';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toLocaleString();
  }

  function fmtBytes(b) {
    if (b == null) return '—';
    if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
    if (b >= 1048576)    return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024)       return (b / 1024).toFixed(1) + ' KB';
    return b + ' B';
  }

  function shortHost(host) {
    return host.replace(/\.example\.com$/, '');
  }

  function dateLabel(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function esc(str) {
    const el = document.createElement('span');
    el.textContent = str;
    return el.innerHTML;
  }

  function isoDate(date) {
    return date.toISOString().split('T')[0];
  }

  function addDays(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return isoDate(d);
  }

  function clampDate(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function setActiveDatePill(selector) {
    datePills.querySelectorAll('.date-pill').forEach(p => p.classList.remove('active'));
    datePills.querySelector(selector)?.classList.add('active');
  }

  function loadSavedState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      if (!saved) return;

      selectedHost = typeof saved.selectedHost === 'string' ? saved.selectedHost : '';
      selectedDays = [1, 3, 7, 30].includes(saved.selectedDays) ? saved.selectedDays : 7;
      selectedRange = ['preset', 'all', 'custom'].includes(saved.selectedRange) ? saved.selectedRange : 'preset';
      customStart = typeof saved.customStart === 'string' ? saved.customStart : '';
      customEnd = typeof saved.customEnd === 'string' ? saved.customEnd : '';
      breakdownMetric = ['visitors', 'visits'].includes(saved.breakdownMetric) ? saved.breakdownMetric : 'visitors';
    } catch (err) {
      console.warn('Failed to load saved dashboard state:', err);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        selectedHost,
        selectedDays,
        selectedRange,
        customStart,
        customEnd,
        breakdownMetric,
      }));
    } catch (err) {
      console.warn('Failed to save dashboard state:', err);
    }
  }

  function applyStateToControls() {
    if (selectedRange === 'all') {
      setActiveDatePill('[data-range="all"]');
      customRange.classList.add('hidden');
    } else if (selectedRange === 'custom') {
      setActiveDatePill('[data-range="custom"]');
      customRange.classList.remove('hidden');
    } else {
      setActiveDatePill(`[data-days="${selectedDays}"]`);
      customRange.classList.add('hidden');
    }

    metricToggle.querySelectorAll('.metric-toggle-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.metric === breakdownMetric);
    });
  }

  function openDatePicker(input) {
    input.focus();
    try {
      input.showPicker?.();
    } catch {
      // Some browsers only allow showPicker during direct input activation.
    }
  }

  function resetCustomRange() {
    customEnd = todayDate;
    customStart = addDays(todayDate, -6);
    customStartInput.value = customStart;
    customEndInput.value = customEnd;
    syncCustomDateBounds();
  }

  function setCustomDateLimits() {
    const start = customStartInput.value;
    const end = customEndInput.value;

    customStartInput.min = allTimeStart;
    customStartInput.max = end || todayDate;
    customEndInput.min = start || allTimeStart;
    customEndInput.max = todayDate;
  }

  function clearCustomRange() {
    customStart = '';
    customEnd = '';
    customStartInput.value = '';
    customEndInput.value = '';
    setCustomDateLimits();
    openDatePicker(customStartInput);
  }

  function syncCustomDateBounds() {
    const minDate = allTimeStart;
    const maxDate = todayDate;
    const start = clampDate(customStartInput.value || customStart || minDate, minDate, maxDate);
    const end = clampDate(customEndInput.value || customEnd || maxDate, start, maxDate);

    customStart = start;
    customEnd = end;
    customStartInput.value = start;
    customEndInput.value = end;
    customStartInput.min = minDate;
    customStartInput.max = end;
    customEndInput.min = start;
    customEndInput.max = maxDate;
  }

  function showCustomRange() {
    selectedRange = 'custom';
    syncCustomDateBounds();
    customRange.classList.remove('hidden');
    openDatePicker(customStartInput);
  }

  function breakdownLabel() {
    return breakdownMetric === 'visitors' ? 'Unique Visitors' : 'Visits';
  }

  function breakdownValue(row) {
    if (breakdownMetric === 'visitors') return row.uniques ?? 0;
    return row.visits ?? row.requests ?? 0;
  }

  function updateBreakdownBadges() {
    const label = breakdownMetric === 'visitors' ? 'VISITORS' : 'VISITS';
    devicesMetricBadge.textContent = label;
    countriesMetricBadge.textContent = label;
  }

  /* ── Date math ────────────────────────────────── */
  function getRange() {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const end = isoDate(tomorrow);

    if (selectedRange === 'all') {
      return { start: allTimeStart, end };
    }

    if (selectedRange === 'custom' && customStart && customEnd) {
      return { start: customStart, end: addDays(customEnd, 1) };
    }

    const start = new Date(tomorrow);
    start.setDate(tomorrow.getDate() - selectedDays);
    return {
      start: isoDate(start),
      end,
    };
  }

  function buildQS(extra, { includeHost = true } = {}) {
    const { start, end } = getRange();
    const p = new URLSearchParams({ start, end, ...extra });
    if (includeHost && selectedHost) p.set('host', selectedHost);
    return '?' + p;
  }

  async function api(path) {
    const res = await fetch(path);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error || 'API error');
    return data;
  }

  async function loadDateRange() {
    todayDate = isoDate(new Date());
    if (selectedRange === 'custom' && customStart && customEnd) {
      customStartInput.value = customStart;
      customEndInput.value = customEnd;
      syncCustomDateBounds();
    } else {
      resetCustomRange();
    }

    try {
      const range = await api('/api/date-range');
      if (range?.startDate) {
        allTimeStart = range.startDate;
        syncCustomDateBounds();
      }
    } catch (err) {
      console.error('Failed to load stored date range:', err);
    }

    applyStateToControls();
  }

  /* ── Error / loading ──────────────────────────── */
  function showError(msg) {
    errorBanner.textContent = msg;
    errorBanner.classList.remove('hidden');
  }
  function hideError() { errorBanner.classList.add('hidden'); }

  function setLoading(on) {
    document.body.classList.toggle('loading', on);
    if (on) {
      setText('kpi-visitors', '...');
      setText('kpi-pageviews', '...');
      setText('kpi-requests', '...');
      setText('kpi-bandwidth', '...');
    }
  }

  function setText(id, val) { document.getElementById(id).textContent = val; }

  function updateRefreshStatus() {
    const isPaused = document.visibilityState !== 'visible';
    autoRefreshStatus.classList.toggle('paused', isPaused);
    autoRefreshStatus.querySelector('.live-label').textContent = isPaused ? 'PAUSED' : 'AUTO 30S';
  }

  function updateLastUpdated() {
    lastUpdated.textContent = 'LAST UPDATED ' + new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  /* ── Animated counter ─────────────────────────── */
  function animateValue(el, target) {
    const text = typeof target === 'string' ? target : fmt(target);
    if (typeof target !== 'number' || target === 0) { el.textContent = text; return; }
    const dur = 600;
    const start = performance.now();
    const from = 0;
    function tick(now) {
      const t = Math.min((now - start) / dur, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      el.textContent = fmt(Math.round(from + (target - from) * ease));
      if (t < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  /* ── Chart.js shared config ───────────────────── */
  const gridColor = 'rgba(100,140,255,0.12)';
  const tickColor = '#5E6A82';

  Chart.defaults.font.family = "'JetBrains Mono', monospace";
  Chart.defaults.font.size = 10;
  Chart.defaults.color = tickColor;

  /* ── Render: sites ────────────────────────────── */
  function renderSites(hosts, allVisitors, uniqMap, { silent = false } = {}) {
    sitesStrip.innerHTML = '';

    const allCard = makeSiteCard('', 'all sites', allVisitors, 'unique visitors', { silent });
    sitesStrip.appendChild(allCard);

    hosts.forEach(h => {
      const uniques = uniqMap?.get(h.host);
      const count = uniques != null ? uniques : h.visits;
      const label = uniques != null ? 'unique visitors' : 'visits';
      const card = makeSiteCard(h.host, shortHost(h.host), count, label, { silent });
      sitesStrip.appendChild(card);
    });
  }

  function siteUrl(host) {
    if (!host) return null;
    return `https://${host}`;
  }

  function makeSiteCard(host, label, count, countLabel, { silent = false } = {}) {
    const btn = document.createElement('button');
    btn.className = 'site-card'
      + (host === selectedHost ? ' active' : '')
      + (silent ? ' no-anim' : '');
    btn.dataset.host = host;

    const url = siteUrl(host);
    const linkHtml = url
      ? `<a class="site-link" href="${esc(url)}" target="_blank" rel="noopener" title="Open ${esc(label)}">↗</a>`
      : '';

    btn.innerHTML = `
      <div class="site-top">
        <span class="site-name">${esc(label)}</span>
        ${linkHtml}
      </div>
      <span class="site-visits">${fmt(count)}</span>
      <span class="site-visits-label">${countLabel}</span>
    `;

    btn.addEventListener('click', (e) => {
      if (e.target.closest('.site-link')) return;
      selectedHost = host;
      saveState();
      sitesStrip.querySelectorAll('.site-card').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      loadDashboard();
    });
    return btn;
  }

  /* ── Sparkline helpers ─────────────────────────── */
  function smoothLine(pts) {
    if (pts.length < 2) return '';
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
    }
    return d;
  }

  function renderSparkline(containerId, data, color) {
    const el = document.getElementById(containerId);
    if (!el || !data || data.length < 2) { if (el) el.innerHTML = ''; return; }
    const w = 60, h = 24;
    const max = Math.max(...data);
    if (max === 0) { el.innerHTML = ''; return; }
    const pts = data.map((v, i) => ({
      x: (i / (data.length - 1)) * w,
      y: h - (v / max) * h * 0.85,
    }));
    const line = smoothLine(pts);
    const area = line + ` L ${w} ${h} L 0 ${h} Z`;
    const cHex = color.replace('#', '');
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="display:block">
      <defs><linearGradient id="sp-${cHex}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.25"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient></defs>
      <path d="${area}" fill="url(#sp-${cHex})"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5"/>
    </svg>`;
  }

  /* ── Render: KPIs ─────────────────────────────── */
  function pageViewTotal(pageViews) {
    if (!Array.isArray(pageViews) || pageViews.length === 0) return null;
    return pageViews.reduce((sum, d) => sum + (d.pageViews || 0), 0);
  }

  function renderKPIs(timeseries, { animate = true, pageViews = [] } = {}) {
    const isHostView = !!selectedHost;
    const workerPageViews = pageViewTotal(pageViews);
    const hasPageViews = workerPageViews != null || timeseries.some(d => d.pageViews != null);
    visitorsLbl.textContent = isHostView ? 'VISITS' : 'UNIQUE VISITORS';

    const totals = timeseries.reduce((a, d) => ({
      visitors: a.visitors + (isHostView ? (d.visits || 0) : (d.uniques || 0)),
      pageViews: a.pageViews + (d.pageViews || 0),
      requests: a.requests + (d.requests || 0),
      bytes: a.bytes + (d.bytes || 0),
    }), { visitors: 0, pageViews: 0, requests: 0, bytes: 0 });
    if (workerPageViews != null) totals.pageViews = workerPageViews;

    if (animate) {
      animateValue(document.getElementById('kpi-visitors'), totals.visitors);
      if (hasPageViews) {
        animateValue(document.getElementById('kpi-pageviews'), totals.pageViews);
      } else {
        document.getElementById('kpi-pageviews').textContent = '—';
      }
      animateValue(document.getElementById('kpi-requests'), totals.requests);
    } else {
      document.getElementById('kpi-visitors').textContent = fmt(totals.visitors);
      document.getElementById('kpi-pageviews').textContent = hasPageViews ? fmt(totals.pageViews) : '—';
      document.getElementById('kpi-requests').textContent = fmt(totals.requests);
    }
    document.getElementById('kpi-bandwidth').textContent = fmtBytes(totals.bytes);

    const sparkVisitors = timeseries.map(d => isHostView ? (d.visits || 0) : (d.uniques || 0));
    const sparkPV = timeseries.map(d => d.pageViews || 0);
    const sparkReq = timeseries.map(d => d.requests || 0);
    const sparkBytes = timeseries.map(d => d.bytes || 0);
    renderSparkline('kpi-spark-visitors', sparkVisitors, C.cyan);
    renderSparkline('kpi-spark-pageviews', sparkPV, C.amber);
    renderSparkline('kpi-spark-requests', sparkReq, C.indigo);
    renderSparkline('kpi-spark-bandwidth', sparkBytes, C.rose);
  }

  /* ── Render: timeseries ───────────────────────── */
  function renderTimeseries(data, { silent = false } = {}) {
    const isHostView = !!selectedHost;
    const labels = data.timeseries.map(d => dateLabel(d.date));
    const primary = data.timeseries.map(d => isHostView ? (d.visits || 0) : (d.uniques || 0));
    const secondary = isHostView
      ? data.timeseries.map(d => d.requests || 0)
      : data.timeseries.map(d => d.pageViews || 0);

    granBadge.textContent = data.granularity === 'hourly' ? 'HOURLY' : 'DAILY';

    if (timeseriesChart) {
      timeseriesChart.data.labels = labels;
      timeseriesChart.data.datasets[0].label = isHostView ? 'Visits' : 'Unique Visitors';
      timeseriesChart.data.datasets[0].data = primary;
      timeseriesChart.data.datasets[1].label = isHostView ? 'Requests' : 'Page Views';
      timeseriesChart.data.datasets[1].data = secondary;
      timeseriesChart.update(silent ? 'none' : undefined);
      return;
    }

    const ctx = document.getElementById('timeseries-chart').getContext('2d');
    const cyanGrad = ctx.createLinearGradient(0, 0, 0, 280);
    cyanGrad.addColorStop(0, 'rgba(46,196,160,0.3)');
    cyanGrad.addColorStop(1, 'rgba(46,196,160,0.02)');
    const amberGrad = ctx.createLinearGradient(0, 0, 0, 280);
    amberGrad.addColorStop(0, 'rgba(155,123,222,0.18)');
    amberGrad.addColorStop(1, 'rgba(155,123,222,0.01)');

    timeseriesChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: isHostView ? 'Visits' : 'Unique Visitors',
            data: primary,
            borderColor: C.cyan,
            backgroundColor: cyanGrad,
            fill: true,
            tension: 0.35,
            pointRadius: 3,
            pointHoverRadius: 6,
            pointBackgroundColor: C.cyan,
            pointBorderWidth: 0,
            pointHoverBorderColor: '#fff',
            pointHoverBorderWidth: 2,
            borderWidth: 2,
          },
          {
            label: isHostView ? 'Requests' : 'Page Views',
            data: secondary,
            borderColor: C.amber,
            backgroundColor: amberGrad,
            fill: true,
            tension: 0.35,
            pointRadius: 2,
            pointHoverRadius: 5,
            pointBackgroundColor: C.amber,
            pointBorderWidth: 0,
            pointHoverBorderColor: '#fff',
            pointHoverBorderWidth: 2,
            borderWidth: 1.5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: {
            labels: { usePointStyle: true, pointStyleWidth: 8, padding: 20 },
          },
          tooltip: {
            backgroundColor: 'rgba(12,18,35,0.9)',
            borderColor: 'rgba(100,140,255,0.12)',
            borderWidth: 1,
            titleFont: { family: "'JetBrains Mono'" },
            bodyFont: { family: "'JetBrains Mono'" },
            padding: 12,
            cornerRadius: 8,
          },
        },
        scales: {
          x: { ticks: { maxRotation: 0 }, grid: { color: gridColor } },
          y: { grid: { color: gridColor }, beginAtZero: true },
        },
      },
    });
  }

  /* ── Render: devices (SVG radial bar) ─────────── */
  function renderDevices(devices) {
    const container = document.getElementById('devices-chart');
    const total = devices.reduce((s, d) => s + breakdownValue(d), 0);
    if (!total) { container.innerHTML = ''; return; }

    const deviceColors = [C.cyan, C.amber, C.rose, C.indigo];
    const items = devices.slice(0, 3).map(d => ({
      name: d.device,
      pct: Math.round((breakdownValue(d) / total) * 100),
      count: breakdownValue(d),
    }));

    const cx = 90, cy = 90, radii = [64, 48, 32], stroke = 10, startAngle = -90;
    const borderColor = 'rgba(100,140,255,0.12)';

    function arcPath(acx, acy, r, startDeg, endDeg) {
      const clampEnd = Math.min(endDeg, startDeg + 359.9);
      const s = (startDeg * Math.PI) / 180;
      const e = (clampEnd * Math.PI) / 180;
      const x1 = acx + r * Math.cos(s), y1 = acy + r * Math.sin(s);
      const x2 = acx + r * Math.cos(e), y2 = acy + r * Math.sin(e);
      const large = clampEnd - startDeg > 180 ? 1 : 0;
      return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
    }

    let arcs = '';
    items.forEach((d, i) => {
      const r = radii[i] || radii[radii.length - 1];
      const endAngle = startAngle + (d.pct / 100) * 360;
      arcs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${borderColor}" stroke-width="${stroke}" opacity="0.3"/>`;
      if (d.pct > 0) {
        arcs += `<path d="${arcPath(cx, cy, r, startAngle, endAngle)}" fill="none" stroke="${deviceColors[i]}" stroke-width="${stroke}" stroke-linecap="round" opacity="0.85"/>`;
      }
    });

    let legend = '';
    items.forEach((d, i) => {
      legend += `<circle cx="196" cy="${48 + i * 30}" r="4" fill="${deviceColors[i]}" opacity="0.85"/>`;
      legend += `<text x="206" y="${45 + i * 30}" fill="#5E6A82" font-size="8" font-family="var(--mono)" letter-spacing="0.02em">${esc(d.name)}</text>`;
      legend += `<text x="206" y="${57 + i * 30}" fill="#E8ECF4" font-size="10" font-weight="600" font-family="var(--mono)">${fmt(d.count)}</text>`;
      legend += `<text x="290" y="${52 + i * 30}" fill="#5E6A82" font-size="8.5" text-anchor="end" font-family="var(--mono)">${d.pct}%</text>`;
    });

    container.innerHTML = `<svg viewBox="0 0 300 180" style="width:100%;display:block">${arcs}${legend}</svg>`;
  }

  /* ── Render: countries ────────────────────────── */
  function renderCountries(countries, { silent = false } = {}) {
    const top = countries.slice(0, 10);
    const labels = top.map(c => c.country);
    const values = top.map(breakdownValue);

    const barColors = top.map((_, i) => pieColors[i % pieColors.length] + '40');
    const barBorders = top.map((_, i) => pieColors[i % pieColors.length]);

    if (countriesChart) {
      countriesChart.data.labels = labels;
      countriesChart.data.datasets[0].label = breakdownLabel();
      countriesChart.data.datasets[0].data = values;
      countriesChart.data.datasets[0].backgroundColor = barColors;
      countriesChart.data.datasets[0].borderColor = barBorders;
      countriesChart.update(silent ? 'none' : undefined);
      return;
    }

    countriesChart = new Chart(document.getElementById('countries-chart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: breakdownLabel(),
          data: values,
          backgroundColor: barColors,
          borderColor: barBorders,
          borderWidth: 1,
          borderRadius: 4,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(12,18,35,0.9)',
            borderColor: 'rgba(100,140,255,0.12)',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: (ctx) => `${fmt(ctx.raw)} ${breakdownLabel().toLowerCase()}`,
            },
          },
        },
        scales: {
          x: { grid: { color: gridColor }, beginAtZero: true },
          y: { grid: { display: false } },
        },
      },
    });
  }

  function renderMetricBarChart(chart, canvasId, rows, labelKey, { silent = false } = {}) {
    const top = rows.slice(0, 10);
    const labels = top.map(r => r[labelKey] || 'Unknown');
    const values = top.map(r => r.pageViews || 0);
    const barColors = top.map((_, i) => pieColors[i % pieColors.length] + '40');
    const barBorders = top.map((_, i) => pieColors[i % pieColors.length]);

    if (chart) {
      chart.data.labels = labels;
      chart.data.datasets[0].data = values;
      chart.data.datasets[0].backgroundColor = barColors;
      chart.data.datasets[0].borderColor = barBorders;
      chart.update(silent ? 'none' : undefined);
      return chart;
    }

    return new Chart(document.getElementById(canvasId), {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: 'Page Views',
          data: values,
          backgroundColor: barColors,
          borderColor: barBorders,
          borderWidth: 1,
          borderRadius: 4,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(12,18,35,0.9)',
            borderColor: 'rgba(100,140,255,0.12)',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: (ctx) => `${fmt(ctx.raw)} page views`,
            },
          },
        },
        scales: {
          x: { grid: { color: gridColor }, beginAtZero: true },
          y: { grid: { display: false } },
        },
      },
    });
  }

  function renderBrowsers(browsers, { silent = false } = {}) {
    browsersChart = renderMetricBarChart(browsersChart, 'browsers-chart', browsers, 'browser', { silent });
  }

  function renderOperatingSystems(osRows, { silent = false } = {}) {
    osChart = renderMetricBarChart(osChart, 'os-chart', osRows, 'os', { silent });
  }

  /* ── Render: top pages ────────────────────────── */
  function renderTopPages(pages) {
    const tbody = document.querySelector('#top-pages-table tbody');
    const maxVisits = pages.length ? Math.max(...pages.map(p => p.pageViews || p.visits || p.requests || 0)) : 1;

    tbody.innerHTML = pages.map((p, i) => {
      const val = p.pageViews || p.visits || p.requests || 0;
      const pct = maxVisits ? Math.round((val / maxVisits) * 100) : 0;
      return `<tr>
        <td class="td-rank">${String(i + 1).padStart(2, '0')}</td>
        <td class="td-path">${esc(p.path)}</td>
        <td class="td-num">${fmt(val)}</td>
        <td class="td-num">${fmt(p.requests)}</td>
        <td class="td-bar"><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></td>
      </tr>`;
    }).join('');
  }

  /* ── Data loading ─────────────────────────────── */
  async function loadHosts({ silent = false } = {}) {
    const requestId = ++hostsRequestId;

    try {
      const qs = buildQS(undefined, { includeHost: false });
      const [hosts, analytics, siteUniques] = await Promise.all([
        api('/api/hosts' + qs),
        api('/api/analytics' + qs),
        api('/api/site-uniques' + qs).catch(() => []),
      ]);
      if (requestId !== hostsRequestId) return;

      const totalVisitors = analytics.timeseries.reduce((s, d) => s + (d.uniques || 0), 0);
      const uniqMap = new Map(siteUniques.map(u => [u.host, u.uniques]));
      renderSites(hosts, totalVisitors, uniqMap, { silent });
    } catch (err) {
      console.error('Failed to load hosts:', err);
    }
  }

  function cacheKey() {
    const { start, end } = getRange();
    return `${selectedHost}|${start}|${end}|${breakdownMetric}`;
  }

  function renderFromData(d, { silent = false, animate = true } = {}) {
    updateBreakdownBadges();
    renderKPIs(d.analytics.timeseries, { animate, pageViews: d.pageViews });
    renderTimeseries(d.analytics, { silent });
    renderDevices(d.devices);
    renderCountries(d.countries);
    renderBrowsers(d.browsers);
    renderOperatingSystems(d.osRows);
    renderTopPages(d.topPages);
    updateLastUpdated();
  }

  async function loadDashboard({ silent = false } = {}) {
    const requestId = ++dashboardRequestId;
    hideError();

    const key = cacheKey();
    const cached = dashCache.get(key);
    if (cached && (Date.now() - cached.ts < CACHE_TTL)) {
      renderFromData(cached.data, { silent: true, animate: !silent });
      return;
    }

    if (!silent) setLoading(true);

    try {
      const qs = buildQS();
      const countriesPath = breakdownMetric === 'visitors' ? '/api/visitor-countries' : '/api/countries';
      const devicesPath = breakdownMetric === 'visitors' ? '/api/visitor-devices' : '/api/devices';
      const [analytics, topPages, countries, devices, pageViews, browsers, osRows] = await Promise.all([
        api('/api/analytics' + qs),
        api('/api/top-pages' + qs),
        api(countriesPath + qs),
        api(devicesPath + qs),
        api('/api/page-views' + qs).catch(() => []),
        api('/api/page-browsers' + qs).catch(() => []),
        api('/api/page-os' + qs).catch(() => []),
      ]);
      if (requestId !== dashboardRequestId) return;

      const data = { analytics, topPages, countries, devices, pageViews, browsers, osRows };
      dashCache.set(key, { ts: Date.now(), data });

      renderFromData(data, { silent, animate: !silent });
    } catch (err) {
      showError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function prefetchHost(host) {
    const saved = selectedHost;
    selectedHost = host;
    const key = cacheKey();
    selectedHost = saved;
    if (dashCache.has(key)) return;

    try {
      const { start, end } = getRange();
      const p = new URLSearchParams({ start, end });
      if (host) p.set('host', host);
      const qs = '?' + p;
      const countriesPath = breakdownMetric === 'visitors' ? '/api/visitor-countries' : '/api/countries';
      const devicesPath = breakdownMetric === 'visitors' ? '/api/visitor-devices' : '/api/devices';
      const [analytics, topPages, countries, devices, pageViews, browsers, osRows] = await Promise.all([
        api('/api/analytics' + qs),
        api('/api/top-pages' + qs),
        api(countriesPath + qs),
        api(devicesPath + qs),
        api('/api/page-views' + qs).catch(() => []),
        api('/api/page-browsers' + qs).catch(() => []),
        api('/api/page-os' + qs).catch(() => []),
      ]);
      dashCache.set(key, { ts: Date.now(), data: { analytics, topPages, countries, devices, pageViews, browsers, osRows } });
    } catch (err) {
      // Prefetch failures are non-critical
    }
  }

  function prefetchAllHosts() {
    const cards = sitesStrip.querySelectorAll('.site-card');
    cards.forEach(card => {
      const host = card.dataset.host;
      if (host !== selectedHost) prefetchHost(host);
    });
    if (selectedHost !== '') prefetchHost('');
  }

  function refreshCurrentView() {
    if (document.visibilityState !== 'visible') return;
    if (document.body.classList.contains('loading')) return;
    dashCache.clear();
    loadHosts({ silent: true });
    loadDashboard({ silent: true }).then(prefetchAllHosts);
  }

  function startAutoRefresh() {
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    autoRefreshTimer = setInterval(refreshCurrentView, AUTO_REFRESH_MS);
    updateRefreshStatus();
  }

  /* ── Event listeners ──────────────────────────── */
  document.addEventListener('visibilitychange', () => {
    updateRefreshStatus();
    if (document.visibilityState === 'visible') refreshCurrentView();
  });

  datePills.addEventListener('click', (e) => {
    const pill = e.target.closest('.date-pill');
    if (!pill) return;

    if (pill.dataset.range === 'custom') {
      setActiveDatePill('[data-range="custom"]');
      showCustomRange();
      saveState();
      return;
    }

    pill.classList.add('active');
    datePills.querySelectorAll('.date-pill').forEach(p => {
      if (p !== pill) p.classList.remove('active');
    });
    customRange.classList.add('hidden');
    selectedRange = pill.dataset.range === 'all' ? 'all' : 'preset';
    if (pill.dataset.days) selectedDays = parseInt(pill.dataset.days);
    saveState();
    loadHosts();
    loadDashboard();
  });

  customApply.addEventListener('click', () => {
    const start = customStartInput.value;
    const end = customEndInput.value;

    if (!start || !end) {
      showError('Choose both a start and end date.');
      return;
    }
    if (start > end) {
      showError('Start date must be before the end date.');
      return;
    }

    hideError();
    syncCustomDateBounds();
    selectedRange = 'custom';
    saveState();
    loadHosts();
    loadDashboard();
  });

  customClear.addEventListener('click', () => {
    hideError();
    selectedRange = 'custom';
    setActiveDatePill('[data-range="custom"]');
    clearCustomRange();
    saveState();
  });

  customStartInput.addEventListener('change', () => {
    if (!customStartInput.value) {
      customStart = '';
      setCustomDateLimits();
      saveState();
      return;
    }

    const minDate = allTimeStart;
    customStartInput.value = clampDate(customStartInput.value, minDate, todayDate);
    if (customEndInput.value && customEndInput.value < customStartInput.value) {
      customEndInput.value = customStartInput.value;
    }
    syncCustomDateBounds();
    saveState();
  });

  customEndInput.addEventListener('change', () => {
    if (!customEndInput.value) {
      customEnd = '';
      setCustomDateLimits();
      saveState();
      return;
    }

    customEndInput.value = clampDate(customEndInput.value, customStartInput.value, todayDate);
    syncCustomDateBounds();
    saveState();
  });

  customRange.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      customApply.click();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      customClear.click();
    }
  });

  metricToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.metric-toggle-btn');
    if (!btn || btn.dataset.metric === breakdownMetric) return;
    metricToggle.querySelectorAll('.metric-toggle-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    breakdownMetric = btn.dataset.metric;
    saveState();
    loadDashboard();
  });

  /* ── Init ─────────────────────────────────────── */
  loadSavedState();
  updateBreakdownBadges();
  loadDateRange().finally(() => {
    saveState();
    loadHosts();
    loadDashboard().then(prefetchAllHosts);
    startAutoRefresh();
  });
})();
