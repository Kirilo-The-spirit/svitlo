import fs from 'node:fs/promises';
import path from 'node:path';

import admin from 'firebase-admin';

function initFirebase() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw || admin.apps.length) return admin.apps.length > 0;
  try {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(raw))
    });
    return true;
  } catch (e) {
    console.error('[FCM] init error:', e.message);
    return false;
  }
}

async function sendQueuePush(queue, dateKey, ranges, source) {
  if (!initFirebase()) return;
  const topic = 'svitlo_q_' + queue.replace('.', '_');
  const body = ranges.length
    ? `${dateKey}: ${ranges.join(', ')} (${source})`
    : `${dateKey}: відключення скасовано / не вказані (${source})`;
  try {
    await admin.messaging().send({
      topic,
      notification: {
        title: `Світло ЗП · Черга ${queue} оновлена`,
        body
      },
      android: { priority: 'high' },
      data: { queue, dateKey }
    });
    console.log(`[FCM] sent to ${topic}`);
  } catch (e) {
    console.error(`[FCM] send error (${topic}):`, e.message);
  }
}

const QUEUES = ['1.1','1.2','2.1','2.2','3.1','3.2','4.1','4.2','5.1','5.2','6.1','6.2'];
const DATA_PATH = path.resolve('data/schedule.json');
const MAX_DAYS = 14;
const KYIV_TZ = 'Europe/Kyiv';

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

const kyivDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: KYIV_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function toKyivDateKey(date = new Date()) {
  const parts = kyivDateFmt.formatToParts(date);
  const y = parts.find(p => p.type === 'year').value;
  const m = parts.find(p => p.type === 'month').value;
  const d = parts.find(p => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function addDaysToKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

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

function getTargetDateKeys(daysBack = MAX_DAYS) {
  const todayKey = toKyivDateKey(new Date());
  const keys = [];
  for (let i = 1; i <= daysBack; i++) {
    keys.push(addDaysToKey(todayKey, -i));
  }
  return keys;
}

function parseDateFromHeader(fullText, postDateIso) {
  // Берём только текст ДО первой строки с очередью, чтобы 1.1 не стало 01-01
  const header = fullText
    .split(/^\s*(?:⚡\s*)?(?:черга|підчерга|очередь)?\s*[1-6]\.[12]\s*[:\-]/im)[0]
    .slice(0, 260)
    .toLowerCase();

  const postDate = postDateIso ? new Date(postDateIso) : new Date();
  const baseKey = toKyivDateKey(postDate);
  const [baseYear, baseMonth] = baseKey.split('-').map(Number);

  // 1. "19 грудня" / "1 січня" с защитой перехода 2026 -> 2027
  for (const [mName, mNum] of Object.entries(MONTHS)) {
    const m = header.match(new RegExp(`\\b(\\d{1,2})\\s+${mName}\\b`, 'i'));
    if (m) {
      const day = Number(m[1]);
      const month = Number(mNum);
      if (day < 1 || day > 31) continue;
      let year = baseYear;
      if (baseMonth === 12 && month === 1) year += 1;
      if (baseMonth === 1 && month === 12) year -= 1;
      return `${year}-${mNum}-${String(day).padStart(2, '0')}`;
    }
  }

  // 2. "19.12" / "19.12.2026" только в заголовке
  const dm = header.match(/\b(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\b/);
  if (dm) {
    const day = Number(dm[1]);
    const month = Number(dm[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      let year = dm[3] ? Number(dm[3]) : baseYear;
      if (!dm[3]) {
        if (baseMonth === 12 && month === 1) year += 1;
        if (baseMonth === 1 && month === 12) year -= 1;
      }
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 3. "на завтра"
  if (/завтра/.test(header)) return addDaysToKey(baseKey, 1);

  // 4. "сьогодні" / обновления (включая опечатку "основлено")
  return baseKey;
}

function parseQueuesFromText(text) {
  const found = {};
  const lines = text.split(/\r?\n/);
  let curQ = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    // Стоп-слова: отсекаем ГОП (00:00-24:00), дисклеймеры и подписи каналов
    if (/графіки\s+обмеження\s+потужності|\(гоп\)|актуальні\s+графіки|стабілізаційні\s+відключення|@prozaporizhzhia|@zaporizka_sish/i.test(line)) {
      curQ = null;
      continue;
    }

    const qm = line.match(/^(?:⚡\s*)?(?:черга|підчерга|очередь)?\s*([1-6]\.[12])\s*[:\-.]?\s*(.*)$/i);
    if (qm && QUEUES.includes(qm[1])) {
      curQ = qm[1];
      const ranges = qm[2].match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      if (ranges.length) {
        found[curQ] = [...new Set(ranges.map(r => r.replace(/\s+/g, '')))].sort();
      }
    } else if (curQ) {
      const ranges = line.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || [];
      const textWithoutRanges = line.replace(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g, '');
      if (ranges.length && !/[а-яіїєґ]{4,}/i.test(textWithoutRanges)) {
        const clean = ranges.map(r => r.replace(/\s+/g, ''));
        found[curQ] = [...new Set([...(found[curQ] || []), ...clean])].sort();
      } else {
        curQ = null;
      }
    }
  }

  return Object.keys(found).length >= 4 ? found : null;
}

function normalizeFullQueues(partialQueues) {
  const full = {};
  const cancelledQueues = [];
  for (const q of QUEUES) {
    if (partialQueues[q] && partialQueues[q].length > 0) {
      full[q] = partialQueues[q];
    } else {
      full[q] = [];
      cancelledQueues.push(q);
    }
  }
  return { queues: full, cancelledQueues };
}

function queuesEqual(a, b) {
  return QUEUES.every(q => {
    const arrA = (a[q] || []).slice().sort().join(',');
    const arrB = (b[q] || []).slice().sort().join(',');
    return arrA === arrB;
  });
}

async function fetchZoeSite(missingPastDates) {
  const results = {};
  const maxPages = missingPastDates.length > 0 ? 6 : 1;

  for (let page = 1; page <= maxPages; page++) {
    const url = page === 1
      ? 'https://www.zoe.com.ua/outage/'
      : `https://www.zoe.com.ua/outage/page/${page}/`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.1)' }
      });
      if (!res.ok) break;
      const html = await res.text();
      const text = stripHtml(html);

      const sections = text.split(/(?=(?:ОНОВЛЕНО\s+ГПВ\s+НА|\d{1,2}\s+(?:СІЧНЯ|ЛЮТОГО|БЕРЕЗНЯ|КВІТНЯ|ТРАВНЯ|ЧЕРВНЯ|ЛИПНЯ|СЕРПНЯ|ВЕРЕСНЯ|ЖОВТНЯ|ЛИСТОПАДА|ГРУДНЯ)\s+ПО\s+ЗАПОРІЗЬКІЙ))/i);

      for (const sec of sections) {
        const rawQueues = parseQueuesFromText(sec);
        if (!rawQueues) continue;

        const header = sec.slice(0, 220);
        const dateKey = parseDateFromHeader(header, null);
        const updMatch = header.match(/оновлено\s*(\d{1,2}):(\d{2})/i);
        const updatedTime = updMatch ? `${updMatch[1].padStart(2, '0')}:${updMatch[2]}` : null;

        // Примерный timestamp в Europe/Kyiv для сравнения свежести
        let effectiveTs = Date.now();
        if (updatedTime) {
          const [hh, mm] = updatedTime.split(':').map(Number);
          const todayKey = toKyivDateKey(new Date());
          const d = new Date(`${todayKey}T${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}:00+02:00`);
          if (!Number.isNaN(d.getTime())) effectiveTs = d.getTime();
        }

        if (!results[dateKey]) {
          results[dateKey] = {
            source: 'zoe.com.ua' + (updatedTime ? ` (оновлено ${updatedTime})` : ''),
            official: true,
            queues: rawQueues,
            postDate: new Date(effectiveTs).toISOString(),
            effectiveTs,
            isWeb: true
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

async function fetchTelegram(src) {
  const results = {};
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.1)' }
    });
    if (!res.ok) return results;
    const html = await res.text();
    const blocks = html.split('tgme_widget_message_wrap').slice(1);

    for (const block of blocks) {
      // Убираем reply, чтобы не зацепить старую дату/цифры
      const cleanBlock = block.replace(/<a[^>]*class="tgme_widget_message_reply"[\s\S]*?<\/a>/gi, '');
      const textMatch = cleanBlock.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
      if (!textMatch) continue;

      const text = stripHtml(textMatch[1]);
      const rawQueues = parseQueuesFromText(text);
      if (!rawQueues) continue;

      const dtMatch = cleanBlock.match(/datetime="([^"]+)"/);
      if (!dtMatch) continue;

      const postDate = dtMatch[1];
      const effectiveTs = new Date(postDate).getTime();
      const dateKey = parseDateFromHeader(text, postDate);

      results[dateKey] = {
        source: src.name,
        official: src.official,
        queues: rawQueues,
        postDate,
        effectiveTs,
        isWeb: false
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

  const todayKey = toKyivDateKey(new Date());
  const targetPastKeys = getTargetDateKeys(MAX_DAYS);
  const missingPastDates = targetPastKeys.filter(k => !db.days[k]);

  const collected = {};
  const addResult = (dateKey, entry) => {
    // Отсекаем любые случайные аномальные даты дальше чем 15 дней назад
    if (dateKey < addDaysToKey(todayKey, -(MAX_DAYS + 1))) return;
    if (!collected[dateKey]) collected[dateKey] = [];
    collected[dateKey].push(entry);
  };

  const zoeResults = await fetchZoeSite(missingPastDates);
  for (const [dk, entry] of Object.entries(zoeResults)) addResult(dk, entry);

  for (const src of TG_SOURCES) {
    const tgRes = await fetchTelegram(src);
    for (const [dk, entry] of Object.entries(tgRes)) addResult(dk, entry);
  }

  for (const [dateKey, entries] of Object.entries(collected)) {
    // Сортируем по свежести; если разница <= 1 минуту — приоритет официальному источнику
    const sorted = entries.slice().sort((a, b) => {
      const diff = b.effectiveTs - a.effectiveTs;
      if (Math.abs(diff) <= 1 * 60 * 1000) {
        if (a.isWeb !== b.isWeb) return a.isWeb ? -1 : 1;
        if (a.official !== b.official) return a.official ? -1 : 1;
      }
      return diff;
    });

    const primary = sorted[0];
    const officialEntry = entries.find(e => e.official);
    const otherEntry = entries.find(e => !e.official);

    let status = primary.official ? 'official' : 'community_update';
    let conflict = false;
    if (officialEntry && otherEntry && !queuesEqual(officialEntry.queues, otherEntry.queues)) {
      conflict = true;
    }

    const { queues, cancelledQueues } = normalizeFullQueues(primary.queues);
    const prevDay = db.days[dateKey];
    const tomorrowKey = addDaysToKey(todayKey, 1);
    const shouldNotify = dateKey === todayKey || dateKey === tomorrowKey;
    
    db.days[dateKey] = {
      status,
      conflict,
      source: primary.source,
      official: Boolean(primary.official),
      sourcePostDate: primary.postDate,
      cancelledQueues,
      sourcesChecked: [...new Set(entries.map(e => e.source))],
      updatedAt: new Date().toISOString(),
      queues
    };
    if (shouldNotify) {
      for (const q of QUEUES) {
        const oldQ = (prevDay?.queues?.[q] || []).slice().sort().join(',');
        const newQ = (queues[q] || []).slice().sort().join(',');
        if (oldQ !== newQ) {
          await sendQueuePush(q, dateKey, queues[q] || [], primary.source);
        }
      }
    }
  }

  // Чистим архив старше 14 дней по Киеву (сегодня и будущие даты всегда остаются)
  const cutoffKey = addDaysToKey(todayKey, -MAX_DAYS);
  for (const k of Object.keys(db.days)) {
    if (k < cutoffKey) delete db.days[k];
  }

  db.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(db, null, 2), 'utf8');
  console.log(`Done. Today(Kyiv): ${todayKey}. Stored days: ${Object.keys(db.days).length}. Missing past 14d: ${missingPastDates.length}`);
}

main();
