import fs from 'node:fs/promises';
import path from 'node:path';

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
  const head = fullText.slice(0, 450).toLowerCase();
  const postDate = postDateIso ? new Date(postDateIso) : new Date();
  const baseKey = toKyivDateKey(postDate);
  const [baseYear, baseMonth] = baseKey.split('-').map(Number);

  // 1. Явная дата словом ("23 грудня") — без \b, т.к. \b не работает с кириллицей
  for (const [mName, mNum] of Object.entries(MONTHS)) {
    const re = new RegExp(`(?:^|[^\\d])(\\d{1,2})\\s+${mName}(?=$|[^а-яіїєґa-z])`, 'i');
    const m = head.match(re);
    if (m) {
      const day = Number(m[1]);
      const month = Number(mNum);
      if (day >= 1 && day <= 31) {
        let year = baseYear;
        if (baseMonth === 12 && month === 1) year += 1;
        if (baseMonth === 1 && month === 12) year -= 1;
        return { dateKey: `${year}-${mNum}-${String(day).padStart(2, '0')}`, hasExplicitDate: true };
      }
    }
  }

  // 2. Явная дата цифрами ("23.12" или "23.12.2026")
  const dm = head.match(/(?:^|[^\d])(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?(?!\s*:)(?=$|[^\d])/);
  if (dm) {
    const day = Number(dm[1]);
    const month = Number(dm[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      let year = dm[3] ? Number(dm[3]) : baseYear;
      if (!dm[3]) {
        if (baseMonth === 12 && month === 1) year += 1;
        if (baseMonth === 1 && month === 12) year -= 1;
      }
      return { dateKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, hasExplicitDate: true };
    }
  }

  // 3. Явное указание "на завтра" — важнее слова "оновлено"
  if (/на\s+завтра|завтра\s+діятимуть|завтра\s+по\s+запоріз|гпв\s+на\s+завтра|(?:^|[^а-яіїєґa-z])завтра(?=$|[^а-яіїєґa-z])/i.test(head)) {
    return { dateKey: addDaysToKey(baseKey, 1), hasExplicitDate: true };
  }

  // 4. По умолчанию — дата публикации поста (сегодня для этого поста)
  return { dateKey: baseKey, hasExplicitDate: false };
}

function parseQueuesFromText(text) {
  const found = {};
  const lines = text.split(/\r?\n/);
  let curQ = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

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

  return Object.keys(found).length >= 1 ? found : null;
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

function areQueuesEqual(a, b) {
  if (!a || !b) return false;
  return QUEUES.every(q => JSON.stringify(a[q] || []) === JSON.stringify(b[q] || []));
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
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.4)' }
      });
      if (!res.ok) break;
      const html = await res.text();
      const text = stripHtml(html);

      const sections = text.split(/(?=(?:ОНОВЛЕНО\s+ГПВ\s+НА|\d{1,2}\s+(?:СІЧНЯ|ЛЮТОГО|БЕРЕЗНЯ|КВІТНЯ|ТРАВНЯ|ЧЕРВНЯ|ЛИПНЯ|СЕРПНЯ|ВЕРЕСНЯ|ЖОВТНЯ|ЛИСТОПАДА|ГРУДНЯ)\s+ПО\s+ЗАПОРІЗЬКІЙ))/i);

      for (const sec of sections) {
        const rawQueues = parseQueuesFromText(sec);
        if (!rawQueues) continue;

        const header = sec.slice(0, 260);
        const { dateKey } = parseDateFromHeader(header, null);
        const updMatch = header.match(/оновлено\s*(\d{1,2}):(\d{2})/i);
        const updatedTime = updMatch ? `${updMatch[1].padStart(2, '0')}:${updMatch[2]}` : null;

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
  console.log(`[zoe.com.ua] найдено дней: ${Object.keys(results).length}`);
  return results;
}

async function fetchTelegram(src) {
  const results = {};
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SvitloZP-Bot/2.4)' }
    });
    if (!res.ok) return results;
    const html = await res.text();
    const blocks = html.split('tgme_widget_message_wrap').slice(1);

    for (const block of blocks) {
      // Удаляем блок реплая, чтобы не тянуть старый график из цитаты
      const cleanBlock = block.replace(/<a[^>]*class="tgme_widget_message_reply"[\s\S]*?<\/a>/gi, '');

      const textMatch = cleanBlock.match(
        /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<div[^>]*class="tgme_widget_message_(?:footer|reactions|inline_keyboard)/i
      );
      const rawHtml = textMatch ? textMatch[1] : null;
      if (!rawHtml) continue;

      const text = stripHtml(rawHtml);
      const rawQueues = parseQueuesFromText(text);
      if (!rawQueues) continue;

      const dtMatch = cleanBlock.match(/datetime="([^"]+)"/);
      if (!dtMatch) continue;

      const postDate = dtMatch[1];
      const effectiveTs = new Date(postDate).getTime();
      let { dateKey, hasExplicitDate } = parseDateFromHeader(text, postDate);

      const postDt = new Date(postDate);
      const postHour = Number(
        new Intl.DateTimeFormat('en-GB', { timeZone: KYIV_TZ, hour: '2-digit', hour12: false }).format(postDt)
      );

      // Если даты нет, а есть слово "оновлено"/"обновлено" — это обновление на СЕГОДНЯ, не переносим на завтра
      const isExplicitUpdate = /оновлено|змінено|скориговано|обновлено/i.test(text.slice(0, 220));
      const queueCount = Object.keys(rawQueues).length;

      // Эвристика на завтра срабатывает ТОЛЬКО если:
      // - нет явной даты и нет слова "оновлено"
      // - пост после 19:00
      // - в посте почти полный график (>= 8 очередей)
      // - и все интервалы уже прошли относительно часа публикации
      if (!hasExplicitDate && !isExplicitUpdate && queueCount >= 8 && dateKey === toKyivDateKey(postDt) && postHour >= 19) {
        const allRanges = Object.values(rawQueues).flat();
        const maxEndHour = Math.max(...allRanges.map(r => {
          const endPart = r.split('-')[1] || '00:00';
          return Number(endPart.split(':')[0]);
        }));
        if (maxEndHour <= postHour) {
          dateKey = addDaysToKey(dateKey, 1);
        }
      }

      if (!results[dateKey] || effectiveTs > results[dateKey].effectiveTs) {
        results[dateKey] = {
          source: src.name,
          official: src.official,
          queues: rawQueues,
          postDate,
          effectiveTs,
          isWeb: false
        };
      }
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
  const maxFutureKey = addDaysToKey(todayKey, 2);

  const addResult = (dateKey, entry) => {
    if (dateKey < addDaysToKey(todayKey, -(MAX_DAYS + 1))) return;
    if (dateKey > maxFutureKey) return;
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
    const sorted = entries.slice().sort((a, b) => {
      const diff = b.effectiveTs - a.effectiveTs;
      if (Math.abs(diff) <= 60 * 1000) {
        if (a.official !== b.official) return a.official ? -1 : 1;
      }
      return diff;
    });

    const primary = sorted[0];
    const { queues, cancelledQueues } = normalizeFullQueues(primary.queues);

    // Если в базе уже есть официальный график за этот день с точно такими же очередями —
    // не перезаписываем его копипастой из паблика
    const existing = db.days[dateKey];
    if (existing && existing.official && !primary.official && areQueuesEqual(existing.queues, queues)) {
      continue;
    }

    db.days[dateKey] = {
      status: primary.official ? 'official' : 'community_update',
      conflict: false,
      source: primary.source,
      official: Boolean(primary.official),
      sourcePostDate: primary.postDate,
      cancelledQueues,
      sourcesChecked: [...new Set(entries.map(e => e.source))],
      updatedAt: new Date().toISOString(),
      queues
    };
  }

  const cutoffKey = addDaysToKey(todayKey, -MAX_DAYS);
  for (const k of Object.keys(db.days)) {
    if (k < cutoffKey || k > maxFutureKey) delete db.days[k];
  }

  db.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(db, null, 2), 'utf8');
  console.log(`Done. Today(Kyiv): ${todayKey}. Stored days: ${Object.keys(db.days).length}. Missing past 14d: ${missingPastDates.length}`);
}

main();
