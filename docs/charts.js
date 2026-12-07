const svgNS = 'http://www.w3.org/2000/svg';
const select = document.querySelector('#comparison');
const number = new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });
const format = (metric, value) => metric === 'cost' ? `$${number.format(value)}` : `${number.format(value)} tok/s`;
const available = (point, metric) => Number.isFinite(point[metric]);

function svg(tag, attributes = {}, label) {
  const element = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (label !== undefined) element.textContent = label;
  return element;
}

function chart(data, current, previous, metric) {
  const host = document.querySelector(`#${metric}-chart`);
  const width = Math.max(270, host.clientWidth);
  const height = width < 450 ? 280 : 325;
  const left = 55, right = width - 18, top = 27, bottom = height - 52;
  const points = data.current.points.filter(point => available(point, metric));
  const history = previous?.[metric] ?? [];
  const combined = [...points, ...history];
  const minQuality = Math.floor(Math.min(...combined.map(p => p.quality)) / 5) * 5 - 1;
  const maxQuality = Math.ceil(Math.max(...combined.map(p => p.quality)) / 5) * 5 + 1;
  // log1p spreads the inexpensive models while keeping zero-cost models visible.
  const transform = metric === 'cost' ? value => Math.log1p(value / .0001) : value => value;
  const inverse = metric === 'cost' ? value => .0001 * Math.expm1(value) : value => value;
  const max = Math.max(transform(Math.max(...combined.map(p => p[metric]))) * 1.04, .01);
  const x = value => left + (right - left) * transform(value) / max;
  const y = value => bottom - (bottom - top) * (value - minQuality) / (maxQuality - minQuality);
  const plot = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Epoch quality against ${metric}` });
  plot.append(svg('text', { x: left, y: 15 }, 'Epoch Capabilities Index'));
  for (let i = 0; i <= 4; i += 1) {
    const quality = minQuality + (maxQuality - minQuality) * i / 4;
    plot.append(svg('line', { x1: left, x2: right, y1: y(quality), y2: y(quality), class: 'grid' }));
    plot.append(svg('text', { x: left - 8, y: y(quality) + 4, 'text-anchor': 'end' }, Math.round(quality)));
  }
  const intervals = width < 450 ? 3 : 5;
  for (let i = 0; i <= intervals; i += 1) {
    const value = inverse(max * i / intervals);
    plot.append(svg('text', { x: x(value), y: bottom + 21, 'text-anchor': i === intervals ? 'end' : 'middle' },
      metric === 'cost' ? format(metric, value) : Math.round(value)));
  }
  plot.append(svg('text', { x: (left + right) / 2, y: height - 4, 'text-anchor': 'middle' },
    metric === 'cost' ? 'USD per workload · log scale' : 'Output tokens per second'));
  function draw(points, className) {
    if (className !== 'ordinary' && points.length > 1) {
      plot.append(svg('polyline', { points: points.map(p => `${x(p[metric])},${y(p.quality)}`).join(' '), class: className }));
    }
    for (const point of points) {
      const circle = svg('circle', { cx: x(point[metric]), cy: y(point.quality), r: className === 'ordinary' ? 3 : 5, class: className });
      circle.append(svg('title', {}, `${point.name} · ${point.quality} ECI · ${format(metric, point[metric])}`));
      plot.append(circle);
    }
  }
  draw(points, 'ordinary');
  draw(history, 'previous');
  draw(current[metric], 'current');
  host.replaceChildren(plot);
  const list = document.querySelector(`#${metric}-list`);
  list.replaceChildren(...current[metric].map(point => {
    const item = document.createElement('li');
    item.textContent = `${point.name} · ${point.quality} ECI · ${format(metric, point[metric])}`;
    return item;
  }));
}

async function load() {
  const response = await fetch('data.json');
  if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`);
  const data = await response.json();
  const latest = data.history.at(-1);
  const earlier = data.history.slice(0, -1).reverse();
  select.add(new Option('Current week only', ''));
  for (const snapshot of earlier) select.add(new Option(`Week of ${snapshot.week}`, snapshot.week));
  select.disabled = !earlier.length;
  select.value = earlier[0]?.week ?? '';
  const change = latest.frontierChanged === null ? 'First public snapshot'
    : latest.frontierChanged ? 'Pareto frontier changed' : 'Pareto frontier unchanged';
  document.querySelector('#status').textContent =
    `Week of ${latest.week} · ${change} · ${data.history.length} weekly snapshot${data.history.length === 1 ? '' : 's'}`;
  document.querySelector('#coverage').textContent =
    `${latest.coverage.cost} cost matches · ${latest.coverage.speed} speed matches · Probes ${data.speedWindow.join(' to ')} (UTC) · Updated ${data.retrievedAt.slice(0, 10)}`;
  document.querySelector('#dashboard').hidden = false;
  function render() {
    const previous = earlier.find(snapshot => snapshot.week === select.value);
    for (const metric of ['cost', 'speed']) chart(data, latest, previous, metric);
  }
  select.addEventListener('change', render);
  new ResizeObserver(render).observe(document.querySelector('main'));
  render();
}

load().catch(error => {
  document.querySelector('#status').textContent = 'The weekly snapshot could not be loaded.';
  console.error(error);
});
