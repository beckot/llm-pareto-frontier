import { createChartViewport, enableChartGestures, enableChartKeys } from './chart-viewport.js';

const svgNS = 'http://www.w3.org/2000/svg';
const byId = id => document.getElementById(id);
const theme = byId('theme');
theme.value = document.documentElement.dataset.theme || 'system';
theme.addEventListener('change', () => {
  const root = document.documentElement;
  if (theme.value === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme.value;
  try {
    localStorage.setItem('pareto-theme', theme.value);
  } catch {}
});

const comparison = byId('comparison');
const scope = byId('scope');
const table = byId('model-table');
const chartHost = byId('chart');
const pastList = byId('past-list');
const chartDetail = byId('chart-detail');
const smallScreen = matchMedia('(max-width: 43.75rem)');
const qualityFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const speedFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const costFormat = new Intl.NumberFormat('en', { maximumSignificantDigits: 4 });
const formatValue = (metric, value) => metric === 'cost' ? '$' + costFormat.format(value) : speedFormat.format(value);
const available = (point, metric) => Number.isFinite(point[metric]) && Number.isFinite(point.quality);

const metrics = {
  cost: {
    heading: 'Quality vs. cost',
    note: 'Lower is better. OpenRouter list price for 1,000 input and 1,000 output tokens.',
    column: 'Cost',
    axis: 'USD per workload · log scale',
    unit: ' per workload',
    direction: 1,
  },
  speed: {
    heading: 'Quality vs. speed',
    note: 'Higher is better. Seven-day median of short OpenRouter probes, capped at 20 output tokens.',
    column: 'tok/s',
    axis: 'Output tokens per second',
    unit: ' tok/s',
    direction: -1,
  },
};

function svg(tag, attributes = {}, label) {
  const element = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (label !== undefined) element.textContent = label;
  return element;
}

function renderRows(host, rows, metric) {
  const body = host.tBodies[0];
  body.replaceChildren();
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 3;
    cell.textContent = 'No matching measurements for this metric.';
    return;
  }
  for (const point of rows) {
    const row = body.insertRow();
    row.insertCell().textContent = point.name;
    row.insertCell().textContent = qualityFormat.format(point.quality);
    row.insertCell().textContent = formatValue(metric, point[metric]);
  }
}

function renderList(metric, rows, historicalRows, historicalWeek, sort) {
  const config = metrics[metric];
  const ordered = points => [...points].sort((a, b) => {
    const byMetric = config.direction * (a[metric] - b[metric]);
    const byQuality = b.quality - a.quality;
    const comparison = sort === 'quality' ? byQuality || byMetric : byMetric || byQuality;
    return comparison || a.name.localeCompare(b.name);
  });
  const sortButtons = table.querySelectorAll('[data-sort]');
  for (const button of sortButtons) {
    const active = button.dataset.sort === sort;
    const descending = sort === 'quality' || metric === 'speed';
    if (active) button.parentElement.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    else button.parentElement.removeAttribute('aria-sort');
    button.lastElementChild.textContent = active ? (descending ? '↓' : '↑') : '';
  }
  byId('sort-metric').textContent = config.column;
  table.caption.textContent = config.heading + ', current week';
  renderRows(table, ordered(rows), metric);

  pastList.hidden = !historicalWeek;
  if (historicalWeek) {
    const label = 'Frontier from ' + historicalWeek;
    pastList.querySelector('summary').textContent = label;
    const pastTable = pastList.querySelector('table');
    pastTable.caption.textContent = config.heading + ', ' + historicalWeek;
    byId('past-metric').textContent = config.column;
    renderRows(pastTable, ordered(historicalRows), metric);
  }
}

function chart(metric, points, current, previous, week, previousWeek) {
  const config = metrics[metric];
  const combined = [...points, ...current, ...previous];
  byId('past-legend').hidden = !previous.length;
  byId('chart-tools').hidden = chartDetail.hidden = !combined.length;
  if (!combined.length) {
    chartHost.textContent = 'No matching measurements for this metric.';
    return;
  }

  const width = chartHost.clientWidth;
  if (!width) return;
  const compact = width < 450;
  const height = compact ? 285 : 350;
  const left = compact ? 33 : 48;
  const right = width - 18;
  const top = 29;
  const bottom = height - 49;
  const plotWidth = right - left;
  const plotHeight = bottom - top;
  const scores = combined.map(point => point.quality);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const step = Math.max(1, Math.ceil((max - min) / 20) * 5);
  const minQuality = Math.floor((min - 1) / step) * step;
  const maxQuality = Math.ceil((max + 1) / step) * step;
  const qualityRange = maxQuality - minQuality;
  // log1p spreads the inexpensive models while keeping zero-cost models visible.
  const transform = metric === 'cost' ? value => Math.log1p(value / .0001) : value => value;
  const inverse = metric === 'cost' ? value => .0001 * Math.expm1(value) : value => value;
  const limit = Math.max(transform(Math.max(...combined.map(point => point[metric]))) * 1.04, .01);

  const plot = svg('svg', {
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    tabindex: '0',
    'aria-label': config.heading + '. Press plus or minus to zoom, arrow keys to pan, or Home to reset. Switch to List for exact model values.',
  });
  const clip = svg('clipPath', { id: 'plot-clip' });
  clip.append(svg('rect', { x: left, y: top, width: plotWidth, height: plotHeight }));
  const defs = svg('defs');
  defs.append(clip);
  const axes = svg('g');
  const dataLayer = svg('g', { 'clip-path': 'url(#plot-clip)' });
  plot.append(defs, svg('text', { x: left, y: 17 }, 'Epoch Capabilities Index'), axes, dataLayer);
  plot.append(svg('text', { x: (left + right) / 2, y: height - 3, 'text-anchor': 'middle' }, config.axis));

  const marks = [];
  const lines = [];
  function draw(rows, className, snapshotWeek) {
    const rowMarks = rows.map(point => ({
      point, snapshotWeek,
      x: plotWidth * transform(point[metric]) / limit,
      y: plotHeight * (maxQuality - point.quality) / qualityRange,
      dot: svg('circle', { r: className === 'ordinary' ? 3 : 5, class: className }),
    }));
    if (className !== 'ordinary' && rows.length > 1) {
      const line = svg('polyline', { class: className });
      lines.push({ line, rowMarks });
      dataLayer.append(line);
    }
    marks.push(...rowMarks);
    dataLayer.append(...rowMarks.map(mark => mark.dot));
  }
  draw(points, 'ordinary', week);
  draw(previous, 'previous', previousWeek);
  draw(current, 'current', week);

  const marker = svg('circle', { r: 8, class: 'point-focus', visibility: 'hidden' });
  dataLayer.append(marker);
  const target = svg('rect', {
    x: left - 12, y: top - 8, width: plotWidth + 24, height: plotHeight + 20,
    fill: 'transparent', class: 'plot-hit',
  });
  plot.append(target);
  chartHost.replaceChildren(plot);

  const zoomIn = byId('zoom-in');
  const zoomOut = byId('zoom-out');
  const reset = byId('zoom-reset');
  let frame = 0;
  let pinned;
  const viewport = createChartViewport(plotWidth, plotHeight, () => {
    plot.classList.toggle('is-zoomed', viewport.zoomed);
    zoomIn.disabled = viewport.atMax;
    zoomOut.disabled = reset.disabled = !viewport.zoomed;
    if (!frame) frame = requestAnimationFrame(renderViewport);
  });
  const projectX = mark => left + viewport.x(mark.x);
  const projectY = mark => top + viewport.y(mark.y);
  const inPlot = (x, y) => x >= left && x <= right && y >= top && y <= bottom;

  function show(mark) {
    const visible = mark && inPlot(projectX(mark), projectY(mark));
    marker.setAttribute('visibility', visible ? 'visible' : 'hidden');
    if (visible) {
      marker.setAttribute('cx', projectX(mark));
      marker.setAttribute('cy', projectY(mark));
    }
    const label = mark?.point.name ?? 'Inspect a model';
    const details = mark
      ? qualityFormat.format(mark.point.quality) + ' ECI · ' + formatValue(metric, mark.point[metric]) +
        config.unit + ' · Week of ' + mark.snapshotWeek
      : 'Tap or hover over a point to see its values. Tap or click again to clear a selection.';
    const [title, text] = chartDetail.children;
    if (title.textContent !== label) title.textContent = label;
    if (text.textContent !== details) text.textContent = details;
  }

  function renderViewport() {
    frame = 0;
    if (!plot.isConnected) return;
    const qualityAt = position => maxQuality - viewport.dataY(position) / plotHeight * qualityRange;
    const high = qualityAt(0);
    const low = qualityAt(plotHeight);
    const tickStep = viewport.zoomed ? Math.max(1, Math.ceil((high - low) / 5)) : step;
    const ticks = [];
    for (let quality = Math.ceil(low / tickStep) * tickStep; quality <= high; quality += tickStep) {
      const y = top + viewport.y(plotHeight * (maxQuality - quality) / qualityRange);
      ticks.push(svg('line', { x1: left, x2: right, y1: y, y2: y, class: 'grid' }));
      ticks.push(svg('text', { x: left - 7, y: y + 4, 'text-anchor': 'end' }, quality));
    }
    const intervals = compact ? (viewport.zoomed ? 2 : 3) : 6;
    for (let i = 0; i <= intervals; i += 1) {
      const position = plotWidth * i / intervals;
      const value = inverse(limit * viewport.dataX(position) / plotWidth);
      const anchor = i === intervals ? 'end' : 'middle';
      ticks.push(svg('text', { x: left + position, y: bottom + 20, 'text-anchor': anchor }, formatValue(metric, value)));
    }
    axes.replaceChildren(...ticks);
    for (const mark of marks) {
      mark.dot.setAttribute('cx', projectX(mark));
      mark.dot.setAttribute('cy', projectY(mark));
    }
    for (const { line, rowMarks } of lines) {
      line.setAttribute('points', rowMarks.map(mark => projectX(mark) + ',' + projectY(mark)).join(' '));
    }
    show(pinned);
  }

  function locate(event) {
    const matrix = plot.getScreenCTM();
    if (!matrix) return;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: x - left, y: y - top };
  }

  function nearest(point, radius) {
    let closest;
    let limit = radius ** 2;
    for (const mark of marks) {
      const x = projectX(mark);
      const y = projectY(mark);
      if (!inPlot(x, y)) continue;
      const distance = (point.x + left - x) ** 2 + (point.y + top - y) ** 2;
      if (distance <= limit) {
        closest = mark;
        limit = distance;
      }
    }
    return closest;
  }

  enableChartGestures(target, {
    viewport, locate,
    select(point) {
      const mark = nearest(point, 23);
      pinned = pinned === mark ? undefined : mark;
      show(pinned);
    },
    hover: point => show(nearest(point, 14) || pinned),
    leave: () => show(pinned),
  });
  enableChartKeys(plot, viewport);
  zoomIn.onclick = viewport.zoomIn;
  zoomOut.onclick = viewport.zoomOut;
  reset.onclick = viewport.reset;
  zoomIn.disabled = false;
  zoomOut.disabled = reset.disabled = true;
  renderViewport();
}

async function load() {
  const response = await fetch('data.json');
  if (!response.ok) throw new Error('Snapshot HTTP ' + response.status);
  const data = await response.json();
  const latest = data.history.at(-1);
  const earlier = data.history.slice(0, -1).reverse();
  comparison.add(new Option('Current week only', ''));
  for (const snapshot of earlier) comparison.add(new Option('Week of ' + snapshot.week, snapshot.week));
  comparison.disabled = !earlier.length;
  comparison.value = earlier[0]?.week ?? '';
  byId('history-note').textContent = earlier.length ? '' : 'No earlier snapshot yet.';
  const change = latest.frontierChanged === null ? 'First public snapshot'
    : latest.frontierChanged ? 'Pareto frontier changed' : 'Pareto frontier unchanged';
  byId('status').textContent = 'Week of ' + latest.week + ' · ' + change + ' · ' +
    data.history.length + (data.history.length === 1 ? ' weekly snapshot' : ' weekly snapshots');
  byId('coverage').textContent = latest.coverage.cost + ' cost matches · ' + latest.coverage.speed +
    ' speed matches · Probes ' + data.speedWindow.join(' to ') + ' (UTC) · Updated ' + data.retrievedAt.slice(0, 10);

  let metric = 'cost';
  let view = smallScreen.matches ? 'list' : 'chart';
  let setViewManually = false;
  let sort = 'metric';
  let chartWidth = 0;
  const buttons = document.querySelectorAll('[data-metric], [data-view]');
  function render() {
    const historical = earlier.find(snapshot => snapshot.week === comparison.value);
    const oldRows = historical?.[metric] ?? [];
    const currentRows = latest[metric];
    const allRows = data.current.points.filter(point => available(point, metric));
    const config = metrics[metric];
    byId('metric-heading').textContent = config.heading;
    byId('metric-note').textContent = config.note;
    byId('list-view').hidden = view !== 'list';
    byId('chart-view').hidden = view !== 'chart';
    for (const button of buttons) {
      const active = button.dataset.metric === metric || button.dataset.view === view;
      button.setAttribute('aria-pressed', String(active));
    }
    if (view === 'list') {
      renderList(metric, scope.value === 'all' ? allRows : currentRows, oldRows, historical?.week, sort);
    } else {
      chartWidth = chartHost.clientWidth;
      chart(metric, allRows, currentRows, oldRows, latest.week, historical?.week);
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      if (button.dataset.metric) metric = button.dataset.metric;
      else {
        view = button.dataset.view;
        setViewManually = true;
      }
      render();
    });
  }
  for (const button of table.querySelectorAll('[data-sort]')) {
    button.addEventListener('click', () => {
      sort = button.dataset.sort;
      render();
    });
  }
  comparison.addEventListener('change', () => {
    pastList.open = Boolean(comparison.value);
    render();
  });
  scope.addEventListener('change', render);
  smallScreen.addEventListener('change', event => {
    if (setViewManually) return;
    view = event.matches ? 'list' : 'chart';
    render();
  });
  new ResizeObserver(() => {
    if (view === 'chart' && chartHost.clientWidth !== chartWidth) render();
  }).observe(chartHost);

  byId('dashboard').hidden = false;
  render();
}

load().catch(error => {
  byId('status').textContent = 'The weekly snapshot could not be loaded.';
  console.error(error);
});
