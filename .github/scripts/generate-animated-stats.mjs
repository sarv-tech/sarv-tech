// Draws the animated profile images: typing headline, streak card and trophies.
// Usage: GITHUB_TOKEN=... node generate-animated-stats.mjs <username> <output-dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TYPING_LINES = ['AI Engineer', 'RAG & LLM Apps', 'Full-Stack Developer', 'Open Source Contributor'];

// Minimum value for each tier: bronze, silver, gold, platinum.
const TROPHIES = [
  { key: 'commits', label: 'Commits', tiers: [1, 100, 500, 1000] },
  { key: 'pullRequests', label: 'Pull requests', tiers: [1, 10, 50, 100] },
  { key: 'openSourceMerges', label: 'Open-source merges', tiers: [1, 5, 20, 50] },
  { key: 'issues', label: 'Issues', tiers: [1, 10, 50, 100] },
  { key: 'repositories', label: 'Repositories', tiers: [1, 10, 30, 50] },
  { key: 'stars', label: 'Stars', tiers: [1, 10, 50, 100] },
  { key: 'followers', label: 'Followers', tiers: [1, 10, 50, 100] },
];
const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum'];

const THEMES = {
  '': {
    background: '#ffffff', border: '#d0d7de', title: '#0366d6', text: '#1f2328', muted: '#59636e',
    track: '#e6eaef', accent: '#2da44e', flame: '#e5534b', tiers: ['#a8652a', '#6e7781', '#bf8700', '#0a7ea4'],
  },
  '-dark': {
    background: '#0d1117', border: '#2e343b', title: '#58a6ff', text: '#e6edf3', muted: '#8b949e',
    track: '#21262d', accent: '#39d353', flame: '#ff7b54', tiers: ['#cd7f32', '#b1bac4', '#e3b341', '#56d4dd'],
  },
};

const SANS = `'Segoe UI', Ubuntu, 'Helvetica Neue', sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }';

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const formatNumber = (value) => value.toLocaleString('en-US');

async function graphql(query, variables) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`GitHub API returned ${response.status}: ${await response.text()}`);
  const { data, errors } = await response.json();
  if (errors) throw new Error(`GitHub API error: ${JSON.stringify(errors)}`);
  return data;
}

async function fetchStats(login) {
  const { user, merged } = await graphql(
    `query ($login: String!, $mergedQuery: String!) {
      user(login: $login) {
        contributionsCollection { contributionYears }
        pullRequests { totalCount }
        issues { totalCount }
        followers { totalCount }
        repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100, orderBy: {field: STARGAZERS, direction: DESC}) {
          totalCount
          nodes { stargazerCount }
        }
      }
      merged: search(query: $mergedQuery, type: ISSUE) { issueCount }
    }`,
    { login, mergedQuery: `author:${login} is:pr is:merged is:public -user:${login}` },
  );

  // The API returns at most one year of contributions per request.
  const days = new Map();
  let commits = 0;
  for (const year of user.contributionsCollection.contributionYears) {
    const { user: { contributionsCollection: collection } } = await graphql(
      `query ($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            totalCommitContributions
            contributionCalendar { weeks { contributionDays { date contributionCount } } }
          }
        }
      }`,
      { login, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
    );
    commits += collection.totalCommitContributions;
    for (const week of collection.contributionCalendar.weeks) {
      for (const { date, contributionCount } of week.contributionDays) {
        if (date.startsWith(`${year}-`)) days.set(date, contributionCount);
      }
    }
  }

  return {
    streaks: computeStreaks(days, new Date().toISOString().slice(0, 10)),
    totals: {
      commits,
      pullRequests: user.pullRequests.totalCount,
      openSourceMerges: merged.issueCount,
      issues: user.issues.totalCount,
      repositories: user.repositories.totalCount,
      stars: user.repositories.nodes.reduce((sum, repo) => sum + repo.stargazerCount, 0),
      followers: user.followers.totalCount,
    },
  };
}

function computeStreaks(days, today) {
  const none = { length: 0, start: null, end: null };
  let total = 0;
  let firstDate = null;
  let run = none;
  let longest = none;
  for (const [date, count] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    if (date > today) break;
    if (count > 0) {
      total += count;
      firstDate ??= date;
      run = { length: run.length + 1, start: run.length ? run.start : date, end: date };
      if (run.length > longest.length) longest = run;
    } else if (date !== today) {
      run = none; // An empty today doesn't break the streak, because the day isn't over.
    }
  }
  return { total, firstDate, current: run, longest };
}

function formatDate(date, withYear) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', ...(withYear && { year: 'numeric' }),
  });
}

function formatRange({ length, start, end }) {
  if (!length) return 'Starts with your next commit';
  if (start === end) return formatDate(start, true);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${formatDate(start, !sameYear)} – ${formatDate(end, true)}`;
}

function renderTyping(theme) {
  const width = 480;
  const height = 44;
  const charWidth = 15;
  const typeTime = 0.08;
  const eraseTime = 0.035;
  const holdTime = 1.6;
  const gapTime = 0.35;

  // Timeline of [time, line index, visible characters] steps.
  const steps = [];
  let time = 0;
  TYPING_LINES.forEach((line, index) => {
    for (let n = 0; n <= line.length; n++, time += typeTime) steps.push([time, index, n]);
    time += holdTime;
    for (let n = line.length - 1; n >= 0; n--, time += eraseTime) steps.push([time, index, n]);
    time += gapTime;
  });
  const keyTimes = steps.map(([at]) => (at / time).toFixed(5)).join(';');
  const animate = (attribute, values) =>
    `<animate attributeName="${attribute}" calcMode="discrete" dur="${time.toFixed(2)}s" repeatCount="indefinite" keyTimes="${keyTimes}" values="${values.join(';')}"/>`;
  const left = (line) => (width - line.length * charWidth) / 2;
  const text = (line) =>
    `<text x="${left(line)}" y="31" textLength="${line.length * charWidth}" lengthAdjust="spacingAndGlyphs">${escapeXml(line)}</text>`;

  const lines = TYPING_LINES.map((line, index) => `
  <clipPath id="line${index}"><rect x="${left(line)}" y="0" width="0" height="${height}">${animate('width', steps.map(([, at, n]) => (at === index ? n * charWidth : 0)))}</rect></clipPath>
  <g clip-path="url(#line${index})">${text(line)}</g>`).join('');
  const cursor = `<rect class="cursor" y="8" x="${width / 2}" width="2.5" height="29" fill="${theme.accent}">${animate('x', steps.map(([, at, n]) => left(TYPING_LINES[at]) + n * charWidth + 2))}</rect>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(TYPING_LINES.join(', '))}">
  <style>
    text { font: 600 25px ${MONO}; fill: ${theme.title}; }
    .static { display: none; }
    .cursor { animation: blink 0.9s steps(1) infinite; }
    @keyframes blink { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .moving { display: none; } .static { display: inline; } }
  </style>
  <g class="moving">${lines}
  ${cursor}</g>
  <g class="static">${text(TYPING_LINES[0])}</g>
</svg>
`;
}

function renderStreak({ total, firstDate, current, longest }, theme) {
  const ring = 2 * Math.PI * 44;
  const share = longest.length ? current.length / longest.length : 0;
  const column = (x, value, label, detail, delay) => `
  <g class="fade" style="animation-delay: ${delay}s" text-anchor="middle">
    <text x="${x}" y="88" class="number">${formatNumber(value)}</text>
    <text x="${x}" y="122" class="label">${label}</text>
    <text x="${x}" y="146" class="detail">${detail}</text>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="690" height="200" viewBox="0 0 690 200" role="img" aria-label="Current streak ${current.length} days, longest streak ${longest.length} days, ${total} total contributions">
  <style>
    text { font-family: ${SANS}; }
    .number { font-size: 34px; font-weight: 700; fill: ${theme.text}; }
    .label { font-size: 15px; font-weight: 600; fill: ${theme.title}; }
    .detail { font-size: 12px; fill: ${theme.muted}; }
    .fade { animation: fade 0.7s ease-out both; }
    .ring { stroke-dasharray: ${(ring * share).toFixed(1)} ${ring.toFixed(1)}; animation: draw 1.4s ease-out 0.3s backwards; }
    .flame { transform-origin: 345px 38px; animation: flicker 1.3s ease-in-out infinite alternate; }
    @keyframes fade { from { opacity: 0; transform: translateY(8px); } }
    @keyframes draw { from { stroke-dasharray: 0 ${ring.toFixed(1)}; } }
    @keyframes flicker { from { transform: scale(0.94, 0.9); } to { transform: scale(1.05, 1.12); } }
    ${REDUCED_MOTION}
  </style>
  <rect x="0.5" y="0.5" width="689" height="199" rx="5" fill="${theme.background}" stroke="${theme.border}"/>
  <path d="M230 40V160M460 40V160" stroke="${theme.border}"/>${column(115, total, 'Total contributions', firstDate ? `Since ${formatDate(firstDate, true)}` : 'None yet', 0.1)}${column(575, longest.length, 'Longest streak', formatRange(longest), 0.5)}
  <circle cx="345" cy="78" r="44" fill="none" stroke="${theme.track}" stroke-width="6"/>
  <circle class="ring" cx="345" cy="78" r="44" fill="none" stroke="${theme.accent}" stroke-width="6" transform="rotate(-90 345 78)"/>
  <circle cx="345" cy="32" r="15" fill="${theme.background}"/>
  <path class="flame" fill="${theme.flame}" d="M346 16c1 6 9 10 9 18a10 10 0 0 1-20 0c0-4 2-7 4-9 0 3 1 5 3 6 0-6 1-11 4-15z"/>
  <g class="fade" style="animation-delay: 0.3s" text-anchor="middle">
    <text x="345" y="91" class="number">${formatNumber(current.length)}</text>
    <text x="345" y="150" class="label">Current streak</text>
    <text x="345" y="172" class="detail">${formatRange(current)}</text>
  </g>
</svg>
`;
}

function renderTrophies(totals, theme) {
  const earned = TROPHIES.map((trophy) => ({
    ...trophy,
    value: totals[trophy.key],
    tier: trophy.tiers.findLastIndex((minimum) => totals[trophy.key] >= minimum),
  })).filter(({ tier }) => tier >= 0);
  const width = 690;
  const cell = width / Math.max(earned.length, 1);

  const cups = earned.map(({ label, value, tier, tiers }, index) => {
    const color = theme.tiers[tier];
    const next = tiers[tier + 1];
    const progress = next ? (value - tiers[tier]) / (next - tiers[tier]) : 1;
    return `
  <g transform="translate(${(cell * (index + 0.5)).toFixed(1)} 0)" text-anchor="middle">
    <g class="pop" style="animation-delay: ${(index * 0.12).toFixed(2)}s">
      <g class="float" style="animation-delay: ${(index * 0.25).toFixed(2)}s">
        <path d="M-15 25h-10c0 13 5 19 14 20M15 25h10c0 13-5 19-14 20" fill="none" stroke="${color}" stroke-width="3.5"/>
        <path d="M-17 20h34c0 20-5 31-14 34v8h9v6h-24v-6h9v-8c-9-3-14-14-14-34z" fill="${color}"/>
        <g clip-path="url(#cup)"><rect class="shine" x="-6" y="14" width="9" height="60" fill="#ffffff" opacity="0.55" style="animation-delay: ${(1 + index * 0.25).toFixed(2)}s"/></g>
      </g>
      <text y="98" class="number">${formatNumber(value)}</text>
      <text y="117" class="label">${label}</text>
      <text y="135" class="tier" fill="${color}">${TIER_NAMES[tier]}</text>
      <rect x="-32" y="145" width="64" height="4" rx="2" fill="${theme.track}"/>
      <rect x="-32" y="145" width="${(64 * progress).toFixed(1)}" height="4" rx="2" fill="${color}"/>
    </g>
  </g>`;
  }).join('');
  const summary = earned.map(({ label, value, tier }) => `${label} ${value} (${TIER_NAMES[tier]})`).join(', ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="168" viewBox="0 0 ${width} 168" role="img" aria-label="Trophies: ${summary}">
  <style>
    text { font-family: ${SANS}; }
    .number { font-size: 20px; font-weight: 700; fill: ${theme.text}; }
    .label { font-size: 11.5px; fill: ${theme.muted}; }
    .tier { font-size: 12px; font-weight: 600; }
    .pop { animation: pop 0.6s ease-out backwards; }
    .float { animation: float 2.4s ease-in-out infinite alternate; }
    .shine { transform: translateX(-34px) skewX(-18deg); animation: shine 4s ease-in-out infinite; }
    @keyframes pop { from { opacity: 0; transform: translateY(14px); } }
    @keyframes float { to { transform: translateY(-4px); } }
    @keyframes shine { 0%, 60% { transform: translateX(-34px) skewX(-18deg); } 90%, 100% { transform: translateX(54px) skewX(-18deg); } }
    ${REDUCED_MOTION}
  </style>
  <clipPath id="cup"><path d="M-17 20h34c0 20-5 31-14 34v8h9v6h-24v-6h9v-8c-9-3-14-14-14-34z"/></clipPath>
  <rect x="0.5" y="0.5" width="${width - 1}" height="167" rx="5" fill="${theme.background}" stroke="${theme.border}"/>${cups}
</svg>
`;
}

const [username, outputDir] = process.argv.slice(2);
if (!username || !outputDir || !process.env.GITHUB_TOKEN) {
  console.error('Usage: GITHUB_TOKEN=... node generate-animated-stats.mjs <username> <output-dir>');
  process.exit(1);
}

const { streaks, totals } = await fetchStats(username);
console.log(JSON.stringify({ streaks, totals }, null, 2));

mkdirSync(outputDir, { recursive: true });
for (const [suffix, theme] of Object.entries(THEMES)) {
  writeFileSync(join(outputDir, `typing${suffix}.svg`), renderTyping(theme));
  writeFileSync(join(outputDir, `streak${suffix}.svg`), renderStreak(streaks, theme));
  writeFileSync(join(outputDir, `trophies${suffix}.svg`), renderTrophies(totals, theme));
}
