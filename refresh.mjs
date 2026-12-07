import { readFile, rename, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const feeds = {
  quality: 'https://epoch.ai/data/eci_scores.csv',
  prices: 'https://models.dev/api.json',
  speed: 'https://raw.githubusercontent.com/Jwrede/llm-bench-data/main/data/',
};
const output = new URL('./docs/data.json', import.meta.url);
const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(35_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

function csv(text) {
  const rows = text.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/).map(line =>
    [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))/g)]
      .map(([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain));
  const headers = rows.shift();
  if (!headers.includes('Model') || !headers.includes('eci')) throw new Error('Unexpected Epoch CSV schema');
  if (rows.some(row => row.length !== headers.length)) throw new Error('Malformed Epoch CSV row');
  return rows.map(row => Object.fromEntries(headers.map((key, index) => [key, row[index]])));
}

const normalize = name => name.trim().toLowerCase().replace(/\s+/g, '-');
const iso = date => date.toISOString().slice(0, 10);
const offset = (date, days) => new Date(date.getTime() + days * 86_400_000);
const usable = value => Number.isFinite(value) && value >= 0;
const round = (value, places) => Number(value.toFixed(places));

function frontier(points, metric, direction) {
  const eligible = points.filter(point => usable(point[metric]));
  return eligible.filter(point => !eligible.some(other => {
    const gain = direction * (other[metric] - point[metric]);
    return other.quality >= point.quality && gain >= 0 && (other.quality > point.quality || gain > 0);
  })).sort((a, b) => a[metric] - b[metric] || a.id.localeCompare(b.id))
    .map(({ id, name, quality, [metric]: value }) => ({ id, name, quality, [metric]: value }));
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

async function previousData() {
  try {
    const data = JSON.parse(await readFile(output, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.history) || !Array.isArray(data.current?.points)) {
      throw new Error('Unexpected public history schema');
    }
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function main() {
  const now = new Date();
  const utcDay = new Date(iso(now));
  const localDay = new Date(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(now));
  const week = iso(offset(localDay, -((localDay.getUTCDay() + 6) % 7)));
  const dates = Array.from({ length: 7 }, (_, index) => iso(offset(utcDay, index - 7)));
  const [scoresText, pricesText, ...days] = await Promise.all([
    download(feeds.quality), download(feeds.prices),
    ...dates.map(day => download(`${feeds.speed}${day.slice(0, 7)}/${day}.jsonl`)),
  ]);
  const scores = csv(scoresText);
  const prices = JSON.parse(pricesText).openrouter?.models;
  if (!prices || !Object.keys(prices).length || !scores.length) throw new Error('Missing quality or OpenRouter pricing data');

  const probes = new Map();
  let probeRows = 0;
  for (const [index, day] of days.entries()) {
    const rows = day.trim().split(/\r?\n/).map(line => JSON.parse(line));
    if (!rows.length) throw new Error(`No probes for ${dates[index]}`);
    for (const row of rows) {
      if (!row.timestamp?.startsWith(dates[index])) throw new Error(`Unexpected probe timestamp for ${dates[index]}`);
      probeRows += 1;
      if (row.status !== 'healthy' || !Number.isFinite(row.tokens_per_sec) || row.tokens_per_sec <= 0) continue;
      if (!probes.has(row.model)) probes.set(row.model, []);
      probes.get(row.model).push(row.tokens_per_sec);
    }
  }

  const names = new Map();
  for (const row of scores) {
    const key = normalize(row.Model);
    if (!row.eci || !Number.isFinite(Number(row.eci))) continue;
    // An ambiguous normalized name must not silently match a provider model.
    names.set(key, names.has(key) ? null : row);
  }
  const points = [];
  for (const [id, entry] of Object.entries(prices)) {
    const slug = id.split('/').at(-1);
    const score = names.get(normalize(slug));
    if (!score) continue;
    const input = entry.cost?.input;
    const output = entry.cost?.output;
    const samples = probes.get(id) ?? [];
    points.push({
      id, name: score.Model, quality: Number(score.eci),
      cost: usable(input) && usable(output) ? round((input + output) / 1000, 8) : null,
      speed: samples.length >= 10 ? round(median(samples), 1) : null,
      probes: samples.length,
    });
  }
  points.sort((a, b) => a.id.localeCompare(b.id));
  const coverage = {
    quality: scores.length, pricedCatalog: Object.keys(prices).length,
    probeRows, probedModels: probes.size, matched: points.length,
    cost: points.filter(point => usable(point.cost)).length,
    speed: points.filter(point => usable(point.speed)).length,
  };
  if (!coverage.cost || !coverage.speed) throw new Error('No eligible observations for one or both charts');
  const cost = frontier(points, 'cost', -1);
  const speed = frontier(points, 'speed', 1);
  const old = await previousData();
  const earlier = (old?.history ?? []).filter(entry => entry.week < week);
  const prior = earlier.at(-1);
  const changed = !old || JSON.stringify(points) !== JSON.stringify(old.current.points);
  const frontierChanged = prior ? ['cost', 'speed'].some(metric =>
    JSON.stringify(prior[metric]) !== JSON.stringify({ cost, speed }[metric])) : null;
  const snapshot = { week, cost, speed, frontierChanged, coverage };
  const retrievedAt = now.toISOString();
  const data = {
    version: 1, retrievedAt, speedWindow: [dates[0], dates.at(-1)],
    current: { week, points }, history: [...earlier, snapshot],
  };
  if (!values['dry-run']) {
    const temporary = new URL(`./docs/.data-${process.pid}.tmp`, import.meta.url);
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
    await rename(temporary, output);
  }
  console.log(JSON.stringify({
    action: values['dry-run'] ? 'checked' : 'page_refreshed', week, changed,
    frontier_changed: frontierChanged, history_snapshots: data.history.length,
    coverage, retrieved_at_utc: retrievedAt,
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
