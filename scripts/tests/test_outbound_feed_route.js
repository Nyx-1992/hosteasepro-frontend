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
 * THE MEASUREMENT THAT SETTLED IT:
 *
 *     /api/signup                       405 application/json      (ran)
 *     /api/calendar/<token>             200 text/html  1116294    (never ran)
 *     /api/calendar/<token>.ics         200 text/html  1116294    (never ran)
 *     /api/calendar/[token]?token=<t>   200 text/calendar  1918   (RAN)
 *
 * The last line is the whole diagnosis. The handler is fine. On this
 * project Vercel does not do dynamic-route matching for a bare api/
 * directory: "[token]" is a LITERAL path segment, not a parameter. So
 * /api/calendar/<token> matches no file, falls through to the "/(.*)"
 * catch-all, and is handed the single-page app.
 *
 * WHAT MAKES IT WORK. A rewrite that keeps the bracketed path literal
 * and carries the token in the QUERY STRING, which Vercel does
 * substitute:
 *
 *     /api/calendar/:token  ->  /api/calendar/[token]?token=:token
 *
 * 897 removed an earlier attempt whose destination was the bare
 * "/api/calendar/[token]" with no query string. That failed for a
 * reason worth keeping straight: not because the destination stayed
 * literal — that part is wanted — but because the token was dropped on
 * the way, so the handler had nothing to look up and 404'd. The ?token=
 * fallback it reads (api/calendar/[token].js) exists for exactly this.
 *
 * WHAT IT COST. Nothing announces a feed that returns a web page: a
 * channel parses zero events and quietly believes the property is
 * free. HostEase Pro published no calendar to Airbnb, Booking.com or
 * LekkeSlaap for as long as this had been true, so blocks made in the
 * app never reached a channel and a booking on one channel never
 * blocked the others through HEP. last_served_at was NULL on all six
 * per-channel tokens from 944 — not because they were never pasted,
 * but because nothing was ever served. Imports INTO HEP were
 * unaffected and kept working, which is why the gap stayed invisible.
 *
 * This test pins the routing, not the handler. The handler's output is
 * covered by test_ical_feed_shape.mjs and test_ical_feeds.js.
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
const at = (src) => rewrites.findIndex(r => r.source === src);

console.log('\nThe route exists on disk\n');

ok('api/calendar/[token].js is present',
   fs.existsSync(path.join(ROOT, 'api', 'calendar', '[token].js')),
   'the only dynamic-looking API route in the project; the feed has no other home');

console.log('\nA token in the path reaches the handler\n');

const tokenRule = rewrites.find(r => /^\/api\/calendar\/:[A-Za-z]/.test(r.source));
ok('a /api/calendar/:token rewrite exists', !!tokenRule,
   'without it the path matches no file and the catch-all serves the app page');

if (tokenRule) {
  ok('it keeps the bracketed filename literal',
     /\/api\/calendar\/\[token\]/.test(tokenRule.destination),
     tokenRule.destination + '  ([token] is a real file here, not a parameter)');
  ok('it carries the token in the query string',
     /\?token=:[A-Za-z]/.test(tokenRule.destination),
     tokenRule.destination + '  (897: a destination without ?token= drops it and 404s)');
  ok('the captured name matches on both sides',
     tokenRule.destination.includes(':' + tokenRule.source.split(':')[1]),
     `${tokenRule.source} -> ${tokenRule.destination}`);
}

console.log('\nThe named .ics aliases resolve the same way\n');

const aliases = rewrites.filter(r => /^\/api\/calendar\/[a-z]+\.ics$/.test(r.source));
ok('both property aliases are present', aliases.length === 2,
   aliases.map(r => r.source).join(', ') || 'none found');
for (const a of aliases) {
  ok(`${a.source} targets [token] with a hex ?token=`,
     /^\/api\/calendar\/\[token\]\?token=[a-f0-9]{32}$/.test(a.destination),
     a.destination);
  ok(`${a.source} is matched before the generic :token rule`,
     tokenRule ? at(a.source) < at(tokenRule.source) : false,
     'otherwise ":token" captures "speranta.ics", which is not a token');
}

console.log('\nNothing downstream can swallow it\n');

const catchAllAt = at('/(.*)');
ok('a catch-all to the app page exists', catchAllAt !== -1,
   'without it a deep link into the SPA 404s');
ok('the catch-all is the final rewrite',
   catchAllAt === rewrites.length - 1,
   `found at index ${catchAllAt} of ${rewrites.length}; anything after it is dead`);
if (tokenRule) {
  ok('the calendar rule is matched before the catch-all',
     at(tokenRule.source) < catchAllAt);
  const apiPass = at('/api/(.*)');
  ok('the /api passthrough does not precede the calendar rule',
     apiPass === -1 || apiPass > at(tokenRule.source),
     'a destination of /api/$1 resolves literal files only, so it would shadow [token]');
}

console.log('\nThe handler still accepts what these URLs hand it\n');

const handler = fs.readFileSync(path.join(ROOT, 'api', 'calendar', '[token].js'), 'utf8');
ok('a ?token= query form is read', /searchParams\.get\(['"]token['"]\)/.test(handler),
   'the rewrite above delivers the token this way and no other');
ok('a trailing .ics is stripped before lookup', /\\\.ics\$/i.test(handler),
   'Booking.com will not accept an import URL that does not end in .ics');

console.log('');
if (fail.length) {
  console.log(`${fail.length} failing check(s) — the outbound feed may be serving HTML:\n` +
              fail.map(f => '  - ' + f).join('\n') + '\n');
  process.exit(1);
}
console.log('All outbound-feed routing checks passed.\n');
