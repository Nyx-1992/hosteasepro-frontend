#!/usr/bin/env node
/**
 * The outbound calendar feed must actually be reachable.
 *
 * WHY THIS EXISTS. 17 December, 23:30. The owner pasted HostEase Pro's
 * feed URL into Booking.com's "Import calendar" box and got back
 * "This iCal URL isn't valid". It was not her paste. Every outbound
 * calendar URL on production answered 200 with 1.1 MB of
 * demo/index_fixed.html and Content-Type: text/html — the app's own
 * page, served where an .ics should have been.
 *
 *     /api/signup                  -> 405 application/json   (function ran)
 *     /api/ical-proxy              -> 400                    (function ran)
 *     /api/calendar/<token>        -> 200 text/html 1116294  (never ran)
 *     /api/calendar/<token>?token= -> 200 text/html 1116294  (never ran)
 *
 * THE DIFFERENCE IS LITERAL FILE vs DYNAMIC ROUTE. vercel.json carried
 *
 *     { "source": "/api/(.*)", "destination": "/api/$1" }
 *
 * a rewrite to itself, added to stop the "/(.*)" catch-all swallowing
 * the API. A rewrite DESTINATION resolves against literal files only —
 * it does not re-derive dynamic route parameters. /api/signup found
 * api/signup.js and worked. /api/calendar/<token> found no literal
 * file, fell through to the catch-all, and was served the SPA.
 *
 * WHAT IT COST. Nothing announces a feed that returns a web page: a
 * channel parses zero events and quietly believes the property is
 * free. HostEase Pro had not published a calendar to Airbnb,
 * Booking.com or LekkeSlaap for as long as the rewrite had been there.
 * last_served_at was NULL on all six per-channel tokens — not because
 * nobody had pasted them, but because nothing was ever served. 897
 * fixed this same class of bug once already and the comment at the top
 * of api/calendar/[token].js records it. It came back by another route.
 *
 * This test pins the routing, not the handler. The handler is covered
 * by test_ical_feed_shape.mjs and test_ical_feeds.js.
 *
 * Run: node scripts/tests/test_outbound_feed_route.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const fail = [];
const ok = (name, cond, detail) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name);
  if (!cond) { if (detail) console.log('      ' + detail); fail.push(name); }
};

const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const rewrites = vercel.rewrites || [];

console.log('\nThe route exists on disk\n');

ok('api/calendar/[token].js is present',
   fs.existsSync(path.join(ROOT, 'api', 'calendar', '[token].js')),
   'the only dynamic API route in the project; the feed has no other home');

console.log('\nNothing shadows a dynamic API route\n');

// A rewrite whose source matches /api/<anything> and whose destination
// is itself under /api/ cannot resolve a bracketed filename, so it
// sends every dynamic API path to whatever matches next.
const selfApi = rewrites.filter(r =>
  /^\/api\b/.test(r.source) &&
  /^\/api\b/.test(r.destination) &&
  /[(:*]/.test(r.source));

ok('no pattern rewrite from /api/... back into /api/...',
   selfApi.length === 0,
   selfApi.map(r => `${r.source} -> ${r.destination}`).join('; ') +
   '  (a rewrite destination resolves literal files only, never [token])');

// 897's version of the same bug: naming the bracketed file directly.
const bracketed = rewrites.filter(r => /\[[^\]]+\]/.test(r.destination));
ok('no rewrite points at a bracketed filename',
   bracketed.length === 0,
   bracketed.map(r => `${r.source} -> ${r.destination}`).join('; ') +
   '  (Vercel rewrites to that path literally; it does not substitute)');

console.log('\nThe catch-all stays last, and only last\n');

const catchAllAt = rewrites.findIndex(r => r.source === '/(.*)');
ok('a catch-all to the app page exists', catchAllAt !== -1,
   'without it a deep link into the SPA 404s');
ok('the catch-all is the final rewrite',
   catchAllAt === rewrites.length - 1,
   `found at index ${catchAllAt} of ${rewrites.length}; anything after it is dead`);
ok('the catch-all serves the app, not an API path',
   catchAllAt === -1 || !/^\/api\b/.test(rewrites[catchAllAt].destination));

console.log('\nThe named .ics aliases still point somewhere real\n');

const aliases = rewrites.filter(r => /^\/api\/calendar\/.+\.ics$/.test(r.source));
ok('both property aliases are present', aliases.length === 2,
   aliases.map(r => r.source).join(', ') || 'none found');
for (const a of aliases) {
  ok(`${a.source} targets a 32-char hex token`,
     /^\/api\/calendar\/[a-f0-9]{32}$/.test(a.destination),
     a.destination);
}

console.log('\nThe handler still accepts what the URLs hand it\n');

const handler = fs.readFileSync(path.join(ROOT, 'api', 'calendar', '[token].js'), 'utf8');
ok('a trailing .ics is stripped before lookup', /\\\.ics\$/i.test(handler),
   'Booking.com will not accept an import URL that does not end in .ics');
ok('a ?token= query form is still honoured', /searchParams\.get\(['"]token['"]\)/.test(handler),
   'the fallback that survives a routing change like this one');

console.log('');
if (fail.length) {
  console.log(`${fail.length} failing check(s) — the outbound feed may be serving HTML:\n` +
              fail.map(f => '  - ' + f).join('\n') + '\n');
  process.exit(1);
}
console.log('All outbound-feed routing checks passed.\n');
