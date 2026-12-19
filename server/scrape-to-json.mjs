import fs from 'node:fs/promises';
import path from 'node:path';

const QUEUES = ['1.1','1.2','2.1','2.2','3.1','3.2','4.1','4.2','5.1','5.2','6.1','6.2'];
const DATA_PATH = path.resolve('data/schedule.json');
const MAX_DAYS = 14;

const TG_SOURCES = [
  { id: 'zoe_tg', name: '@Zaporizhzhyaoblenergo_news', url: 'https://t.me/s/Zaporizhzhyaoblenergo_news', official: true },
  { id: 'sich_tg', name: '@zaporizka_sish', url: 'https://t.me/s/zaporizka_sish', official: false },
  { id: 'pro_zp', name: '@ProZaporizhzhia', url: 'https://t.me/s/ProZaporizhzhia', official: false }
];

const MONTHS = {
  'січня': '01', 'січень': '01', 'января': '01',
  'лютого': '02', 'лютий': '02', 'февраля': '02',
  'березня': '03', 'марта': '03',
  'квітня': '04', 'апреля': '04',
  'травня': '05', 'мая': '05',
  'червня': '06', 'июня': '06',
  'липня': '07', 'июля': '07',
  'серпня': '08', 'августа': '08',
  'вересня': '09', 'сентября': '09',
  'жовтня': '10', 'октября': '10',
  'листопада': '11', 'ноября': '11',
  'грудня': '12', 'декабря': '12'
};

function stripHtml(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>|<\/div>|<\/li>|<\/h[1-6]>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;|&mdash;|–|—|−/g, '-')
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/з\s*(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/gi, '$1-$2')
    .replace(/с\s*(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/gi, '$1-$2');
}

function toDateKeyLocal(date) {
  return date.getFullYear() + '-' +
    String(date.getMonth() + 1).padStart(2, '0') + '-' +
    String(date.getDate()).padStart(2, '0');
}

function getTargetDateKeys(daysBack = MAX_DAYS) {
  const keys = [];
  const now = new Date();
  for (let i = 0; i < daysBack; i++) {
    const d = new Date(now.getTime());
    d.setDate(d.getDate() - i);
    keys.push(toDateKeyLocal(d));
  }
  return keys;
}

function parseDateFromText(text, postDateStr, lastKnownDate) {
  const lower = text.toLowerCase();
  const baseDate = postDateStr ? new Date(postDateStr) : new Date();
  const year = baseDate.getFullYear();

  // 1. Формат "19 Грудня" / "20 грудня"
  for (const [mName, mNum] of Object.entries(MONTHS)) {
    const re = new RegExp(`(\\d{1,2})\\s+${mName}`, 'i');
    const m = lower.match(re);
    if (m) {
      let y = year;
      // Переход года: в декабре пост про январь -> следующий год
      if (baseDate.getMonth() === 11 && mNum === '01') y = year + 1;
      if (baseDate.getMonth() === 0 && mNum === '12') y = year - 1;
      return `${y}-${mNum}-${String(m[1]).padStart(2, '0')}`;
    }
  }

  // 2. Формат "19.12" / "19.12.2026"
  const dm = text.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?/);
  if (dm) {
    const d = String(dm[1]).padStart(2, '0');
    const mo = String(dm[2]).padStart(2, '0');
    const y = dm[3] || year;
    return `${y}-${mo}-${d}`;
  }

  // 3. "на завтра" / "завтра -"
  if (/завтра/.test(lower)) {
    const next = new Date(baseDate.getTime());
    next.setDate(next.getDate() + 1);
    return toDateKeyLocal(next);
  }

  // 4. "сьогодні" / "сегодня" / "без вечірніх" / "знову оновили" / "основлено"
  if (/сьогодні|сегодня|без вечірніх|без вечерних|оновлен|оновил|основлен|знову/.test(lower)) {
    return toDateKeyLocal(baseDate);
  }

  // 5. "оновлено" без даты -> привязываем к дате последнего поста с графиком
  if (/оновлен|зміни|обновлен|изменен/.test(lower) && lastKnownDate) {
    return lastKnownDate;
  }

  return toDateKeyLocal(baseDate);
}

function parseQueuesFromText(text) {
  const found = {};
  const lines = text.split(/\r?\n/);
  let curQ = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // Поддерживает: "1.1: 00:00-04:30", "⚡ Черга 1.1", "Підчерга 2.2:"
    const qm = line.match(/(?:⚡|черга|підчерга|очередь)?\s*([1-6]\.[12])\s*[:\-.]?\s*(.*)$/i);
    if (qm && QUEUES.includes(qm[1])) {
      curQ = qm[1];
      const ranges = qm[2].match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      if (ranges.length) found[curQ] = ranges.map(r => r.replace(/\s+/g, ''));
    } else if (curQ) {
      const ranges = line.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      if (ranges.length) {
        found[curQ] = (found[curQ] || []).concat(ranges.map(r => r.replace(/\s+/g, '')));
      }
    }
  }
  return Object.keys(found).length >= 4 ? found : null;
}

function queuesEqual(a, b) {
  return QUEUES.every(q => {
    const arrA = (a[q] || []).slice().sort().join(',');
    const arrB = (b[q] || []).slice().sort().join(',');
    return arrA === arrB;
  });
}

// Отдельный парсер для официального сайта zoe.com.ua/outage/ (с пагинацией)
async function fetchZoeSite(missingDates) {
  const results = {};
  const maxPages = missingDates.length > 2 ? 6 : 1; // Если архив собран — смотрим только 1 страницу

  for (let page = 1; page <= maxPages; page++) {
    const url = page === 1
      ? 'https://www.zoe.com.ua/outage/'
      : `https://www.zoe.com.ua/outage/page/${page}/`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.0)' }
      });
      if (!res.ok) break;
      const html = await res.text();
      const text = stripHtml(html);

      // Режем страницу по заголовкам графиков ZOE ("20 ГРУДНЯ ПО ЗАПОРІЗЬКІЙ ОБЛАСТІ..." / "ОНОВЛЕНО ГПВ НА 19 ГРУДНЯ...")
      const sections = text.split(/(?=(?:ОНОВЛЕНО\s+ГПВ\s+НА|\d{1,2}\s+(?:СІЧНЯ|ЛЮТОГО|БЕРЕЗНЯ|КВІТНЯ|ТРАВНЯ|ЧЕРВНЯ|ЛИПНЯ|СЕРПНЯ|ВЕРЕСНЯ|ЖОВТНЯ|ЛИСТОПАДА|ГРУДНЯ)\s+ПО\s+ЗАПОРІЗЬКІЙ))/i);

      for (const sec of sections) {
        const queues = parseQueuesFromText(sec);
        if (!queues) continue;

        const header = sec.slice(0, 180);
        const dateKey = parseDateFromText(header, null, null);
        const updMatch = header.match(/оновлено\s*(\d{1,2}:\d{2})/i);
        const updatedTime = updMatch ? updMatch[1] : null;
        const isUpdate = /оновлено/i.test(header);

        // На сайте ZOE самые свежие записи идут сверху, поэтому сохраняем только первую найденную запись для даты
        if (!results[dateKey]) {
          results[dateKey] = {
            source: 'zoe.com.ua' + (updatedTime ? ` (оновлено ${updatedTime})` : ''),
            official: true,
            queues,
            updatedTime,
            isUpdate
          };
        }
      }
    } catch (e) {
      console.error(`[zoe.com.ua page ${page}] error:`, e.message);
      break;
    }
  }
  return results;
}

// Отдельный парсер для Telegram-каналов
async function fetchTelegram(src) {
  const results = {};
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.0)' }
    });
    if (!res.ok) return results;
    const html = await res.text();
    const blocks = html.split('tgme_widget_message_wrap').slice(1);
    let lastKnownDate = null;

    // Хронологический порядок: от старых постов к новым, чтобы свежие правки перезаписывали дату
    for (const block of blocks) {
      // Убираем возможный блок reply (ответ на старый пост), чтобы не подтянуть старую дату/цифры
      const cleanBlock = block.replace(/<a[^>]*class="tgme_widget_message_reply"[\s\S]*?<\/a>/gi, '');
      const textMatch = cleanBlock.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
      if (!textMatch) continue;
      const text = stripHtml(textMatch[1]);
      const queues = parseQueuesFromText(text);
      if (!queues) continue;

      const dtMatch = cleanBlock.match(/datetime="([^"]+)"/);
      if (!dtMatch) continue; // без реальной даты поста не гадаем
      const postDate = dtMatch[1];
      const dateKey = parseDateFromText(text, postDate, lastKnownDate);
      lastKnownDate = dateKey;

      const isUpdate = /оновлен|зміни|обновлен|изменен|без вечірніх/i.test(text);
      results[dateKey] = {
        source: src.name,
        official: src.official,
        queues,
        postDate: postDate,
        isUpdate
      };
    }
  } catch (e) {
    console.error(`[${src.name}] error:`, e.message);
  }
  return results;
}

async function main() {
  let db = { updatedAt: null, days: {} };
  try {
    const raw = await fs.readFile(DATA_PATH, 'utf8');
    db = JSON.parse(raw);
    if (!db.days || typeof db.days !== 'object') db.days = {};
  } catch {}

  const targetKeys = getTargetDateKeys(MAX_DAYS);
  const missingDates = targetKeys.filter(k => !db.days[k]);

  const collected = {};
  const addResult = (dateKey, entry) => {
    if (!collected[dateKey]) collected[dateKey] = [];
    collected[dateKey].push(entry);
  };

  // 1. Сайт ZOE (с пагинацией только если не хватает прошлых дней)
  const zoeResults = await fetchZoeSite(missingDates);
  for (const [dk, entry] of Object.entries(zoeResults)) addResult(dk, entry);

  // 2. Все Telegram-каналы
  for (const src of TG_SOURCES) {
    const tgRes = await fetchTelegram(src);
    for (const [dk, entry] of Object.entries(tgRes)) addResult(dk, entry);
  }

  for (const [dateKey, entries] of Object.entries(collected)) {
    // Приоритет: официальный сайт ZOE -> официальный TG ZOE -> остальные TG
    const officialWeb = entries.find(e => e.source.startsWith('zoe.com.ua'));
    const officialTg = entries.find(e => e.official);
    const others = entries.filter(e => !e.official);
    const primary = officialWeb || officialTg || others[0];

    let status = (officialWeb || officialTg) ? 'official' : 'unverified';
    let conflict = false;
    if (primary.official && others.length && !queuesEqual(primary.queues, others[0].queues)) {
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

  // Оставляем строго последние 14 дней + будущее (завтра)
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - MAX_DAYS);
  const cutoffKey = toDateKeyLocal(cutoff);
  for (const k of Object.keys(db.days)) {
    if (k < cutoffKey) delete db.days[k];
  }

  db.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(db, null, 2), 'utf8');
  console.log(`Done. Stored days: ${Object.keys(db.days).length}. Missing in last 14d: ${missingDates.length}`);
}

main();
