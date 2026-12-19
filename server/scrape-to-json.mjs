import fs from 'node:fs/promises';
import path from 'node:path';

const QUEUES = ['1.1','1.2','2.1','2.2','3.1','3.2','4.1','4.2','5.1','5.2','6.1','6.2'];
const DATA_PATH = path.resolve('data/schedule.json');
const MAX_DAYS = 14;

const SOURCES = [
  { id: 'zoe_tg', name: '@Zaporizhzhyaoblenergo_news', url: 'https://t.me/s/Zaporizhzhyaoblenergo_news', official: true },
  { id: 'zoe_web', name: 'zoe.com.ua', url: 'https://www.zoe.com.ua/outage/', official: true },
  { id: 'sich_tg', name: '@zaporizka_sish', url: 'https://t.me/s/zaporizka_sish', official: false }
];

function stripHtml(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>|<\/div>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;|&mdash;|–|—|−/g, '-')
    .replace(/з\s*(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/gi, '$1-$2')
    .replace(/с\s*(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/gi, '$1-$2');
}

function parseDateFromText(text, fallbackYear = new Date().getFullYear()) {
  const m = text.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?/);
  if (!m) return null;
  const d = String(m[1]).padStart(2, '0');
  const mo = String(m[2]).padStart(2, '0');
  const y = m[3] || fallbackYear;
  return `${y}-${mo}-${d}`;
}

function parseQueuesFromText(text) {
  const found = {};
  const lines = text.split(/\r?\n/);
  let curQ = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const qm = line.match(/(?:черга|підчерга|очередь)?\s*([1-6]\.[12])\s*[:\-.]?\s*(.*)$/i);
    if (qm && QUEUES.includes(qm[1])) {
      curQ = qm[1];
      const ranges = qm[2].match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      if (ranges.length) found[curQ] = ranges.map(r => r.replace(/\s+/g, ''));
    } else if (curQ) {
      const ranges = line.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      if (ranges.length) found[curQ] = (found[curQ] || []).concat(ranges.map(r => r.replace(/\s+/g, '')));
    }
  }
  return Object.keys(found).length >= 6 ? found : null;
}

function queuesEqual(a, b) {
  return QUEUES.every(q => {
    const arrA = (a[q] || []).slice().sort().join(',');
    const arrB = (b[q] || []).slice().sort().join(',');
    return arrA === arrB;
  });
}

async function fetchSource(src) {
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/1.0)' }
    });
    if (!res.ok) return null;
    const html = await res.text();
    const text = stripHtml(html);

    const chunks = src.url.includes('t.me/s/')
      ? html.split('tgme_widget_message_text').slice(1).map(c => stripHtml(c.slice(0, 2800))).reverse()
      : [text];

    const results = {};
    for (const chunk of chunks) {
      const queues = parseQueuesFromText(chunk);
      if (!queues) continue;
      const dateKey = parseDateFromText(chunk) || new Date().toISOString().slice(0, 10);
      if (!results[dateKey]) {
        results[dateKey] = {
          source: src.name,
          official: src.official,
          queues,
          fetchedAt: new Date().toISOString()
        };
      }
    }
    return results;
  } catch (e) {
    console.error(`[${src.name}] error:`, e.message);
    return null;
  }
}

async function main() {
  let db = { updatedAt: null, days: {} };
  try {
    const raw = await fs.readFile(DATA_PATH, 'utf8');
    db = JSON.parse(raw);
    if (!db.days || typeof db.days !== 'object') db.days = {};
  } catch {}

  const collected = {};
  for (const src of SOURCES) {
    const res = await fetchSource(src);
    if (!res) continue;
    for (const [dateKey, data] of Object.entries(res)) {
      if (!collected[dateKey]) collected[dateKey] = [];
      collected[dateKey].push(data);
    }
  }

  for (const [dateKey, entries] of Object.entries(collected)) {
    const official = entries.find(e => e.official);
    const others = entries.filter(e => !e.official);

    let status = official ? 'official' : 'unverified';
    let conflict = false;
    const primary = official || others[0];

    if (official && others.length && !queuesEqual(official.queues, others[0].queues)) {
      status = 'conflict';
      conflict = true;
    }

    db.days[dateKey] = {
      status,
      conflict,
      source: primary.source,
      official: status === 'official',
      sourcesChecked: entries.map(e => e.source),
      updatedAt: new Date().toISOString(),
      queues: primary.queues
    };
  }

  const keys = Object.keys(db.days).sort();
  while (keys.length > MAX_DAYS) {
    const oldest = keys.shift();
    delete db.days[oldest];
  }

  db.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(db, null, 2), 'utf8');
  console.log(`Updated schedule.json. Days stored: ${Object.keys(db.days).length}`);
}

main();
