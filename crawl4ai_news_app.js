// server.js
import express from 'express';
import fetch from 'node-fetch';
import { load as cheerioLoad } from 'cheerio';
import OpenAI from 'openai';

const PORT        = process.env.PORT || 3000;
const ARCHIVE_URL = 'https://tldr.tech/ai/archives';
const BASE_URL    = 'https://tldr.tech';

const app = express();
app.use(express.static('public'));

// OpenAI client for translation (ensure OPENAI_API_KEY is set)
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// track which dates we've already fetched
const processedDays = new Set();

// translate a description into Mandarin, preserving English names
async function translateToChinese(text) {
  const resp = await openai.chat.completions.create({
    model: 'gpt-3.5-turbo',
    messages: [
      { role: 'system', content: 'Translate the user text into fluent Mandarin Chinese, but leave any English brand or product names unchanged.' },
      { role: 'user', content: text }
    ]
  });
  return resp.choices[0].message.content.trim();
}

// 1) get all available day pages from the archive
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

  return Array.from(days, ([date, url]) => ({ date, url }));
}

// 2) scrape a single day page and translate its descriptions
async function scrapeDayPage({ date, url }) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) return [];
  const $ = cheerioLoad(await res.text());
  const items = [];

  $('article.mt-3').each((_, art) => {
    const $art     = $(art);
    const $a       = $art.find('a.font-bold').first();
    const rawTitle = $a.text().trim();
    if (!rawTitle || /\(sponsor\)/i.test(rawTitle)) return;

    let link = $a.attr('href') || '';
    if (!/^https?:\/\//.test(link)) link = BASE_URL + link;
    if (link.includes('tldr.tech')) return;

    const title = rawTitle.replace(/\s*\([^)]*\)\s*$/, '');
    const desc   = $art.find('div.newsletter-html').first().text().trim();
    if (!desc) return;

    items.push({ date, title, link, desc });
  });

  // translate descriptions
  for (const it of items) {
    try {
      it.description = await translateToChinese(it.desc);
    } catch {
      it.description = it.desc; // fallback
    }
    delete it.desc;
  }

  return items;
}

// expose available dates
app.get('/api/dates', async (_req, res) => {
  try {
    const days = await fetchArchiveDays();
    res.json({ dates: days.map(d => d.date) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// fetch news for a specific date (or all new ones if no date given)
app.get('/api/fetch-news', async (req, res) => {
  try {
    const days = await fetchArchiveDays();
    let toFetch;

    if (req.query.date) {
      // user selected a specific date
      const found = days.find(d => d.date === req.query.date);
      if (!found) {
        return res.status(400).json({ error: 'Invalid date' });
      }
      toFetch = [found];
    } else {
      // no date param: fetch any unprocessed days
      toFetch = days.filter(d => !processedDays.has(d.date));
    }

    if (toFetch.length === 0) {
      return res.json({ items: [] });
    }

    let allItems = [];
    for (const day of toFetch) {
      const items = await scrapeDayPage(day);
      if (items.length) {
        processedDays.add(day.date);
        allItems = allItems.concat(items);
      }
    }

    res.json({ items: allItems });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// front‑end: date picker + sort + fetch button + table
app.get('/', (_req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
  <title>TLDR AI News</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head><body class="bg-gray-100 py-10">
  <div class="max-w-4xl mx-auto bg-white shadow-xl rounded-2xl p-8">
    <h1 class="text-2xl font-bold mb-4 text-center">TLDR AI – All Articles</h1>

    <div class="flex items-center space-x-4 mb-4">
      <label>
        <span class="mr-2">Date:</span>
        <select id="dateSelect" class="border rounded px-2 py-1"></select>
      </label>

      <button id="fetchBtn" class="bg-blue-600 hover:bg-blue-700 text-white 
        font-semibold py-2 px-4 rounded-xl">Fetch</button>

      <label class="ml-auto flex items-center space-x-2">
        <span>Sort by:</span>
        <select id="sortSelect" class="border rounded px-2 py-1">
          <option value="desc">Latest first</option>
          <option value="asc">Oldest first</option>
        </select>
      </label>
    </div>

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
    let allItems = [];
    const dateSelect = document.getElementById('dateSelect');
    const fetchBtn   = document.getElementById('fetchBtn');
    const sortSelect = document.getElementById('sortSelect');
    const status     = document.getElementById('status');
    const table      = document.getElementById('newsTable');
    const body       = document.getElementById('newsBody');

    // populate the date dropdown on load
    fetch('/api/dates')
      .then(r => r.json())
      .then(({ dates }) => {
        dates.forEach(d => {
          const opt = document.createElement('option');
          opt.value = d;
          opt.textContent = d;
          dateSelect.appendChild(opt);
        });
      });

    function render(items) {
      body.innerHTML = '';
      items.forEach(i => {
        const row = body.insertRow();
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
      table.classList.toggle('hidden', items.length === 0);
    }

    function sortAndRender() {
      const dir = sortSelect.value;
      const sorted = allItems.slice().sort((a, b) =>
        dir === 'asc'
          ? a.date.localeCompare(b.date)
          : b.date.localeCompare(a.date)
      );
      render(sorted);
    }

    fetchBtn.addEventListener('click', async () => {
      const date = dateSelect.value;
      if (!date) return;
      status.textContent = 'Fetching… please wait';
      fetchBtn.disabled = true;

      try {
        const res = await fetch(\`/api/fetch-news?date=\${date}\`);
        const { items } = await res.json();
        if (items.length) {
          allItems = allItems.concat(items);
          sortAndRender();
          status.textContent = \`Added \${items.length} new article\${items.length>1?'s':''}.\`;
        } else {
          status.textContent = 'No new articles for that date.';
        }
      } catch {
        status.textContent = 'Fetch failed.';
      } finally {
        fetchBtn.disabled = false;
      }
    });

    sortSelect.addEventListener('change', sortAndRender);
  </script>
</body></html>`);
});

app.listen(PORT, () => {
  console.log(`Server ready at http://localhost:${PORT}`);
});
