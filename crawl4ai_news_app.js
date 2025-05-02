// server.js
import express from 'express';
import fetch from 'node-fetch';
import { load as cheerioLoad } from 'cheerio';

const PORT        = process.env.PORT || 3000;
const ARCHIVE_URL = 'https://tldr.tech/ai/archives';
const BASE_URL    = 'https://tldr.tech';

const app = express();
app.use(express.static('public'));

// keep track of which days we've already scraped
const processedDays = new Set();

// 1) fetch all day‑page URLs from the archive
async function fetchArchiveDays() {
  const res = await fetch(ARCHIVE_URL, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`Archive fetch failed: ${res.status}`);
  const $ = cheerioLoad(await res.text());

  const days = new Map();
  $('a[href^="/ai/"]').each((_, a) => {
    const href = $(a).attr('href');
    const m = href.match(/\/ai\/(\d{4}-\d{2}-\d{2})$/);
    if (m) days.set(m[1], BASE_URL + href);
  });

  const out = Array.from(days, ([date, url]) => ({ date, url }));
  console.log('→ Found archive days:', out.map(d => d.date).join(', '));
  return out;
}

// 2) scrape one day‑page for its news items, grabbing description from the newsletter‑html div
async function scrapeDayPage({ date, url }) {
  console.log(`→ Scraping day ${date} (${url})`);
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) {
    console.warn(`   • Skipping ${date}, status ${res.status}`);
    return [];
  }
  const $ = cheerioLoad(await res.text());
  const items = [];

  $('article.mt-3').each((_, art) => {
    const $art     = $(art);
    const $a       = $art.find('a.font-bold').first();
    const rawTitle = $a.text().trim();
    if (!rawTitle || /\(sponsor\)/i.test(rawTitle)) return;

    let link = $a.attr('href') || '';
    if (!link.startsWith('http')) link = BASE_URL + link;
    if (link.includes('tldr.tech')) return;

    const title = rawTitle.replace(/\s*\([^)]*\)\s*$/, '');

    // grab the summary from the newsletter-html div
    const desc = $art.find('div.newsletter-html').first().text().trim();
    if (!desc) {
      console.log(`   • no description found for “${title}”`);
      return;
    }

    console.log(`   • → ${title} — ${link}`);
    items.push({ date, title, description: desc, link });
  });

  console.log(`   → Collected ${items.length} article(s) on ${date}`);
  return items;
}

app.get('/api/fetch-news', async (_req, res) => {
  try {
    const days    = await fetchArchiveDays();
    const newDays = days.filter(d => !processedDays.has(d.date));
    if (newDays.length === 0) {
      console.log('→ No new day pages to process.');
      return res.json({ items: [] });
    }

    let allNew = [];
    for (const day of newDays) {
      const dayItems = await scrapeDayPage(day);
      if (dayItems.length) {
        processedDays.add(day.date);
        allNew = allNew.concat(dayItems);
      }
    }

    console.log(`→ Returning ${allNew.length} total new article(s).`);
    res.json({ items: allNew });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/', (_req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
  <title>TLDR AI News – All Articles</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head><body class="bg-gray-100 py-10">
  <div class="max-w-4xl mx-auto bg-white shadow-xl rounded-2xl p-8">
    <h1 class="text-2xl font-bold mb-4 text-center">TLDR AI – All Articles</h1>
    <button id="fetchBtn" class="w-full bg-blue-600 hover:bg-blue-700
      text-white font-semibold py-2 px-4 rounded-xl mb-4">
      Fetch all news
    </button>
    <p id="status" class="text-center text-gray-600 mb-4"></p>
    <table id="newsTable" class="min-w-full text-left text-sm hidden">
      <thead class="bg-gray-200">
        <tr>
          <th class="px-4 py-2">Date</th>
          <th class="px-4 py-2">Title</th>
          <th class="px-4 py-2">Description</th>
          <th class="px-4 py-2">Link</th>
        </tr>
      </thead>
      <tbody id="newsBody"></tbody>
    </table>
  </div>

  <script>
    const btn    = document.getElementById('fetchBtn');
    const status = document.getElementById('status');
    const table  = document.getElementById('newsTable');
    const body   = document.getElementById('newsBody');

    btn.addEventListener('click', async () => {
      status.textContent = 'Fetching… this may take a moment';
      btn.disabled = true;

      try {
        const res = await fetch('/api/fetch-news');
        const { items } = await res.json();

        if (!items.length) {
          status.textContent = 'No new articles.';
        } else {
          items.forEach(i => {
            const row = body.insertRow(0);
            row.innerHTML = \`
              <td class="px-4 py-2 whitespace-nowrap">\${i.date}</td>
              <td class="px-4 py-2 font-medium">\${i.title}</td>
              <td class="px-4 py-2">\${i.description}</td>
              <td class="px-4 py-2">
                <a href="\${i.link}" target="_blank" class="text-blue-600 underline">
                  Open
                </a>
              </td>\`;
          });
          table.classList.remove('hidden');
          status.textContent = \`Added \${items.length} new article\${items.length>1?'s':''}.\`;
        }
      } catch (e) {
        console.error(e);
        status.textContent = 'Failed to fetch news.';
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body></html>`);
});

app.listen(PORT, () => {
  console.log(`Server ready at http://localhost:${PORT}`);
});

  