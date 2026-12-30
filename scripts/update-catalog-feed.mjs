// scripts/update-catalog-feed.mjs
// Zero-dependency Node 20+ script (run weekly by GitHub Actions) that fetches
// newly announced phones from GSMArena RSS/pages, verifies candidate CDN images
// return HTTP 200 image/* (>= 500 bytes), deduplicates, and updates catalog/catalog_feed.json.

import fs from 'node:fs';
import path from 'node:path';

const FEED_PATH = path.resolve(process.cwd(), 'catalog', 'catalog_feed.json');
const RSS_URL = 'https://www.gsmarena.com/rss-news-reviews.php3';
const KNOWN_BRANDS = [
  'Apple',
  'Samsung',
  'OnePlus',
  'Vivo',
  'Oppo',
  'Xiaomi',
  'Redmi',
  'Poco',
  'Realme',
  'Nothing',
  'Motorola',
  'Google',
  'iQOO',
  'Tecno',
  'Infinix',
  'Lava',
  'Lenovo',
  'Honor',
];

function detectDeviceType(model) {
  return /\b(ipad|tab|pad|matepad|surface)\b/i.test(String(model || '')) ? 'TAB' : 'MOBILE';
}
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/[()]/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildCandidates(brand, model) {
  const b = String(brand || '').toLowerCase().trim();
  const cleaned = String(model || '')
    .replace(/\b(wi-?fi|cellular|lte|5g|inch|in)\b/gi, ' ')
    .replace(/\(202[3-9]\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const s1 = slugify(model);
  const s2 = slugify(cleaned);
  const urls = [];
  for (const s of new Set([s1, s2].filter(Boolean))) {
    const pref = s.startsWith(`${b}-`) || s === b ? s : `${b}-${s}`;
    if (b === 'poco' || b === 'redmi') {
      urls.push(`https://fdn2.gsmarena.com/vv/bigpic/xiaomi-${s}.jpg`);
    } else if (b === 'iqoo') {
      urls.push(`https://fdn2.gsmarena.com/vv/bigpic/vivo-${pref}.jpg`);
    } else if (b === 'motorola' && s.startsWith('moto-')) {
      urls.push(`https://fdn2.gsmarena.com/vv/bigpic/motorola-${s}.jpg`);
    }
    urls.push(`https://fdn2.gsmarena.com/vv/bigpic/${pref}.jpg`);
    urls.push(`https://fdn2.gsmarena.com/vv/bigpic/${pref}-5g.jpg`);
    urls.push(`https://fdn2.gsmarena.com/vv/bigpic/${pref}-.jpg`);
  }
  return [...new Set(urls)];
}

async function verifyImageUrl(url) {
  if (!url || !url.startsWith('https://fdn2.gsmarena.com/')) return false;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA, Range: 'bytes=0-2047' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('image/')) return false;
    const buf = await res.arrayBuffer();
    return buf.byteLength >= 500;
  } catch {
    return false;
  }
}

async function findVerifiedImage(brand, model, suggestedUrl) {
  if (suggestedUrl && (await verifyImageUrl(suggestedUrl))) {
    return suggestedUrl;
  }
  for (const cand of buildCandidates(brand, model).slice(0, 6)) {
    if (await verifyImageUrl(cand)) {
      return cand;
    }
  }
  return null;
}

function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .trim();
}

async function fetchRssLaunches() {
  const discovered = [];
  try {
    const res = await fetch(RSS_URL, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml,application/xml,text/xml' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return discovered;
    const xml = await res.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
    const brandPattern = new RegExp(
      `\\b(${KNOWN_BRANDS.join('|')}|Pixel)\\s+([A-Za-z0-9+() .-]{2,35})`,
      'i'
    );
    for (const m of items) {
      const block = m[1];
      const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
      if (!titleMatch) continue;
      const title = decodeXml(titleMatch[1]);
      if (!/\b(announced|official|launched|launches|unveiled|debuts|arrives|introduces)\b/i.test(title)) {
        continue;
      }
      if (/\b(review|vs\.?|comparison|deal|discount|sale|rumor|leak|spotted|tipped|update)\b/i.test(title)) {
        continue;
      }
      const bm = title.match(brandPattern);
      if (!bm) continue;
      let brand = bm[1].trim();
      let model = bm[2].trim();
      if (brand.toLowerCase() === 'pixel') {
        brand = 'Google';
        model = `Pixel ${model}`;
      }
      model = model
        .replace(/\b(review|hands-on|announced|official|leaks?|specs?|renders?|price|tipped|launched|launch|spotted|teased|debuts?|unveiled|gets?|with|in India).*$/i, '')
        .replace(/^[ .,-:]+|[ .,-:]+$/g, '')
        .trim();
      if (model.length < 2 || model.length > 40) continue;

      const imgMatch = block.match(/https:\/\/fdn2\.gsmarena\.com\/[^\s"'<>]+\.(?:jpg|jpeg|png|webp)/i);
      discovered.push({
        brand,
        model_name: model,
        release_year: new Date().getUTCFullYear(),
        suggested_image: imgMatch ? imgMatch[0] : null,
      });
    }
  } catch (err) {
    console.warn(`[update-catalog-feed] RSS fetch skipped: ${err?.message || err}`);
  }
  return discovered;
}

async function main() {
  const raw = fs.readFileSync(FEED_PATH, 'utf8');
  const feed = JSON.parse(raw);
  const existingModels = Array.isArray(feed.models) ? feed.models : [];

  const byKey = new Map();
  for (const m of existingModels) {
    const key = `${String(m.brand || '').trim().toLowerCase()}|${String(m.model_name || '').trim().toLowerCase()}`;
    if (key !== '|') {
      byKey.set(key, m);
    }
  }

  let added = 0;
  const liveEntries = await fetchRssLaunches();
  for (const entry of liveEntries) {
    const key = `${entry.brand.toLowerCase()}|${entry.model_name.toLowerCase()}`;
    if (byKey.has(key)) continue;

    const imageUrl = await findVerifiedImage(entry.brand, entry.model_name, entry.suggested_image);
    const deviceType = detectDeviceType(`${entry.brand} ${entry.model_name}`);
    byKey.set(key, {
      brand: entry.brand,
      model_name: entry.model_name,
      release_year: entry.release_year,
      device_type: deviceType,
      image_url: imageUrl,
      specs: {
        device_type: deviceType,
        network: deviceType === 'TAB' ? 'Wi-Fi / Optional 5G' : '5G / 4G VoLTE',
      },
    });
    added++;
  }

  const sorted = [...byKey.values()].sort((a, b) => {
    const ya = Number(a.release_year || 0);
    const yb = Number(b.release_year || 0);
    if (yb !== ya) return yb - ya;
    const bc = String(a.brand || '').localeCompare(String(b.brand || ''));
    if (bc !== 0) return bc;
    return String(a.model_name || '').localeCompare(String(b.model_name || ''));
  });

  const updatedFeed = {
    schema_version: 1,
    updated_at: added > 0 ? new Date().toISOString() : (feed.updated_at || new Date().toISOString()),
    models: sorted,
  };

  fs.writeFileSync(FEED_PATH, JSON.stringify(updatedFeed, null, 2) + '\n', 'utf8');
  console.log(`[update-catalog-feed] Done. Total: ${sorted.length}, Added: ${added}`);
}

main().catch((err) => {
  console.error('[update-catalog-feed] Failed:', err);
  process.exit(1);
});
