// paper.js: "The Daily Office", a small newspaper made from fixed templates (no AI).
// The same day always gives the same wording; only the numbers move as the day goes on.
import { actorInfo, dayStats, fmtCount, fmtDuration, nameOf, roomLabel } from './state.js';

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Fill {placeholders} in a template.
function fill(tpl, v) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => v[k]);
}

const plural = (n, one, many) => (n === 1 ? one : many);

export function buildPaper(day, t) {
  const seed = hash(day.day || '');
  const choose = (list, salt) => list[(seed + salt * 7919) % list.length];
  const { depts, totals } = dayStats(day, t);

  // ---- facts ----
  const byMerges = depts.slice().sort((a, b) => b.merged - a.merged || a.name.localeCompare(b.name));
  const busiest = depts.slice().sort((a, b) => b.helpers - a.helpers || b.tokens - a.tokens || a.name.localeCompare(b.name))[0];

  let longestTask = null;
  const consider = (title, who, ms) => {
    if (ms > 0 && (!longestTask || ms > longestTask.ms)) longestTask = { title, who, ms };
  };
  for (const e of day.emps || []) {
    if (e.start <= t) consider(e.title || 'a task', nameOf(e.id), Math.min(e.end ?? t, t) - e.start);
  }
  for (const d of day.depts || []) {
    for (const r of d.runs || []) if (r[0] <= t) consider(d.title || 'a task', nameOf(d.id), Math.min(r[1] ?? t, t) - r[0]);
  }

  let fight = null;
  let failedSteps = 0;
  let allSteps = 0;
  for (const id of Object.keys(day.steps || {})) {
    let fails = 0;
    let lastFail = -1;
    let okAfter = false;
    for (const s of day.steps[id]) {
      if (s[0] > t) continue;
      allSteps++;
      if (s[4] === false) {
        fails++;
        lastFail = s[0];
        okAfter = false;
      } else if (lastFail >= 0) okAfter = true;
    }
    failedSteps += fails;
    if (okAfter && fails >= 2 && actorInfo(day, id)?.kind === 'emp' && (!fight || fails > fight.fails)) fight = { id, fails };
  }

  let longestWait = null;
  for (const d of day.depts || []) {
    for (const w of d.waits || []) {
      if (w[0] > t) continue;
      const ms = Math.min(w[1] ?? t, t) - w[0];
      if (!longestWait || ms > longestWait.ms) longestWait = { ms, room: roomLabel(d) };
    }
  }

  // ---- headline ----
  const lead = byMerges[0];
  let headline;
  if (!depts.length) headline = 'The office is still empty';
  else if (totals.merged > 0) {
    headline = fill(choose(['{dept} lands {n} merged pull {requests}', 'Busy desks: {total} pull {total_requests} merged today', '{dept} leads the day with {n} merged'], 1), {
      dept: lead.name, n: lead.merged, requests: plural(lead.merged, 'request', 'requests'), total: totals.merged, total_requests: plural(totals.merged, 'request', 'requests'),
    });
  } else headline = choose(['A quiet day at the office', 'Nothing merged yet, the desks are humming', 'Deep breath: no merges so far'], 2);

  // ---- stories (three of the four, chosen the same way every time for the same day) ----
  const all = [];
  if (busiest && busiest.helpers + busiest.tokens > 0) {
    all.push({
      head: choose(['The busiest corner', 'Where the action is', 'Full house'], 3),
      text: fill(choose([
        '{dept} kept the most people busy: {helpers} {helper_word} joined in and about {tokens} tokens were used.',
        'All eyes on {dept} today, with {helpers} {helper_word} called in and {tokens} tokens spent.',
      ], 4), { dept: busiest.name, helpers: busiest.helpers, helper_word: plural(busiest.helpers, 'helper', 'helpers'), tokens: fmtCount(busiest.tokens) }),
    });
  }
  if (longestTask) {
    all.push({
      head: choose(['The long haul', 'Slow and steady', 'Still at it'], 5),
      text: fill(choose([
        '"{title}" took the longest today: {time} of careful work by {who}.',
        '{who} stayed with "{title}" for {time}, the longest task of the day.',
      ], 6), { title: longestTask.title, who: longestTask.who, time: fmtDuration(longestTask.ms) }),
    });
  }
  if (fight) {
    const info = actorInfo(day, fight.id);
    all.push({
      head: choose(['The toughest fight', 'Never give up', 'Comeback of the day'], 7),
      text: fill(choose([
        '{who} had {n} steps go wrong while working on "{title}", and still got it done in the end.',
        'It took {who} {n} stumbles on "{title}" before things finally worked. Well done.',
      ], 8), { who: nameOf(fight.id), n: fight.fails, title: info?.row.title || 'a task' }),
    });
  }
  if (longestWait && longestWait.ms >= 60000) {
    all.push({
      head: choose(['Waiting for the boss', 'A question in the air', 'Please answer'], 9),
      text: fill(choose([
        'The longest wait for an answer was {time}, in {room}. Questions have a way of piling up.',
        '{room} waited {time} for the owner to answer. The kettle was put on.',
      ], 10), { time: fmtDuration(longestWait.ms), room: longestWait.room }),
    });
  }
  const start = seed % Math.max(1, all.length);
  const rotated = all.slice(start).concat(all.slice(0, start));
  const stories = rotated.length > 3 ? rotated.slice(0, 3) : rotated;
  if (!stories.length) stories.push({ head: 'Nothing to report', text: 'The office is quiet. When work starts, the stories will show up here.' });

  // ---- weather ----
  const rate = allSteps ? failedSteps / allSteps : 0;
  const weather = !allSteps
    ? 'Weather: clear skies, nobody has touched anything yet.'
    : rate < 0.05
      ? 'Weather: sunny with not a cloud in the test queue.'
      : rate < 0.12
        ? 'Weather: mostly sunny, a few small clouds over the red lamps.'
        : rate < 0.25
          ? 'Weather: cloudy, with a good chance of failed tests after lunch.'
          : 'Weather: stormy. Bring an umbrella and a lot of patience.';

  return {
    title: 'The Daily Office',
    date: new Date(day.from).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    headline,
    stories,
    numbers: [
      ['Pull requests merged', String(totals.merged)],
      ['Tasks finished', String(totals.done)],
      ['Helpers called in', String(totals.helpers)],
      ['Tokens used', fmtCount(totals.tokens)],
      ['Steps that went wrong', String(failedSteps)],
    ],
    weather,
  };
}
