// demo.js: a made-up company day, so the whole page works without a server
// (open the page with ?demo=1). Everything here is invented and generic; the random
// numbers come from a fixed seed, so the demo is the same every time.

const HOUR = 3600000;
const MIN = 60000;
const DAY_KEY = '2026-03-12';
const FROM = new Date(2026, 2, 12).getTime();
const TO = new Date(2026, 2, 13).getTime();

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEPTS = [
  { name: 'The Shop Front', project: 'p1', model: 'claude-opus-4-7', tasks: ['Fix the rounding of the cart total', 'Add a gift note to the checkout', 'Make the product page load faster'] },
  { name: 'The App Team', project: 'p2', model: 'claude-opus-4-7', tasks: ['Remember the last screen after a restart', 'Show a friendly message when offline', 'Tidy the settings screen'] },
  { name: 'The Data Movers', project: 'p3', model: 'claude-sonnet-4-6', tasks: ['Move the nightly report to the new format', 'Skip rows with empty dates', 'Add a check for duplicate orders'] },
  { name: 'The Search Party', project: 'p1', model: 'claude-sonnet-4-6', tasks: ['Find products by their old names', 'Rank sold-out items lower', 'Fix the typo suggestions'] },
  { name: 'The Money Counters', project: 'p4', model: 'claude-opus-4-7', tasks: ['Send receipts in the right language', 'Round tax the same way everywhere', 'Add a retry for failed payments'] },
  { name: 'Customer Care', project: 'p5', model: 'claude-haiku-4-5', tasks: ['Answer common questions from the notes', 'Write the weekly summary', 'Update the help pages'] },
];
const ROLES = ['builder', 'builder', 'frontend', 'backend', 'tester', 'reviewer', 'explorer', 'checker', 'writer', 'helper', 'migration'];
const MODELS = ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5'];
const SAY = ['Looking at how this part works.', 'That worked, moving on to the next piece.', 'Checking my notes before I change anything.', 'The result looks right now.', 'Let me try a simpler way.', 'Writing down what I found.'];
const THINK = ['Hmm, let me think...', 'This may be easier than I thought.', 'What would the customer want here?', 'What am I missing?'];
const EDIT = ['Giving the cart some love.', 'Polishing the search page.', 'Tightening a few screws. Then coffee.', 'Working on the receipts.', 'Writing this down so nobody forgets.'];
const RUN = ['Looking for clues.', 'Saving my work. Better safe than sorry.', 'Who moved my things? Oh, that was me.', 'Putting all the pieces together.', 'Now where did I put that?'];
const TEST = ['Testing the cart. Fingers crossed!', 'Test time! Nobody breathe.', 'Trying hard to break it, on purpose.'];
const TEST_BAD = ['Ouch, that one broke. Back to the desk!', 'Red lights! Let me see what went wrong.'];
const TOOL = ['Reading the small print.', 'Opening my toolbox.', 'Clicking through the app like a customer.'];
const WEB = ['Looking something up online.', 'Just a quick search. No cat videos.'];
const PR_TITLES = ['Fix the total', 'Add the new field', 'Tidy up the screen', 'Speed up the page', 'Handle empty rows', 'Retry failed payments', 'Update the help text', 'Rank results better'];

export function demoInfo() {
  return { ok: true, error: null, company: 'Demo Company', today: DAY_KEY, days: [DAY_KEY], now: FROM + 19 * HOUR, demo: true };
}

export function demoDay() {
  const rnd = seeded(20260312);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const between = (a, b) => a + rnd() * (b - a);
  const now = FROM + 19 * HOUR;
  const day = {
    day: DAY_KEY, from: FROM, to: TO, now,
    projects: [{ id: 'p1', title: 'Web shop' }, { id: 'p2', title: 'Mobile app' }, { id: 'p3', title: 'Reports' }, { id: 'p4', title: 'Payments' }, { id: 'p5', title: 'Help centre' }],
    depts: [], emps: [], steps: {},
  };
  let prNumber = 100;

  // Steps for one actor between a and b; `streak` makes a stretch of failed commands.
  const makeSteps = (id, a, b, { manager = false, streak = false, slow = false } = {}) => {
    const out = [];
    let t = a + between(5, 30) * 1000;
    let i = 0;
    let failsLeft = 0;
    while (t < b - 5000) {
      let kind = pick(['run', 'run', 'run', 'edit', 'edit', 'tool', 'say', 'think', 'web', 'err']);
      let text = '';
      let ok = true;
      let len = between(8, 50) * 1000;
      if (streak && i === 6) failsLeft = 4;
      if (slow && i === 4) { kind = 'test'; text = 'Giving it all a good, long shake.'; len = between(150, 220) * 1000; ok = rnd() > 0.3; }
      else if (failsLeft > 0) { kind = 'test'; text = pick(TEST_BAD); ok = false; failsLeft--; }
      else if (kind === 'run') { if (rnd() < 0.3) kind = 'test'; ok = rnd() > (kind === 'test' ? 0.25 : 0.06); text = pick(kind === 'run' ? RUN : ok ? TEST : TEST_BAD); }
      else if (kind === 'edit') text = pick(EDIT);
      else if (kind === 'tool') text = pick(TOOL);
      else if (kind === 'web') text = pick(WEB);
      else if (kind === 'say') text = pick(SAY);
      else if (kind === 'think') text = pick(THINK);
      else { text = 'Oops! Let me try that again.'; ok = false; }
      const end = Math.min(b, t + len);
      out.push([Math.round(t), Math.round(end), kind, text, ok, id + ':' + i++]);
      t = end + between(2, manager ? 90 : 40) * 1000;
    }
    return out;
  };

  const spec = [{ kind: 'ceo', name: 'Front office', project: 'p1', model: 'claude-opus-4-7', tasks: ['Plan the week and answer questions'] }, ...DEPTS];
  spec.forEach((s, di) => {
    const id = 'demo-dept-' + di;
    const start = FROM + (7.8 + di * 0.35 + rnd() * 0.5) * HOUR;
    const runs = [];
    const waits = [];
    let t = start;
    const nRuns = s.kind === 'ceo' ? 3 : 2 + (di % 2);
    for (let r = 0; r < nRuns; r++) {
      const end = t + between(45, 110) * MIN;
      runs.push([Math.round(t), Math.round(end), 'completed']);
      t = end + between(r === 0 ? 8 : 4, 40) * MIN;
    }
    // Moments where the owner has to answer: inside a run, 3 to 25 minutes.
    runs.forEach((r, ri) => {
      if (ri === 0 || rnd() < 0.4) {
        const ws = r[0] + between(10, 30) * MIN;
        const we = Math.min(r[1] - MIN, ws + (di === 3 && ri === 0 ? 25 : between(3, 14)) * MIN);
        waits.push([Math.round(ws), Math.round(we)]);
      }
    });
    const dept = {
      id, title: pick(s.tasks), num: s.kind === 'ceo' ? 0 : di, name: s.name, kind: s.kind || 'dept', project: s.project, model: s.model,
      start: runs[0][0], end: runs[runs.length - 1][1], runs, waits, prs: [], tokens: [],
    };
    // Manager steps, an owner message at the start of each run, and a question at each wait.
    const steps = [];
    runs.forEach((r, ri) => {
      steps.push([r[0] - 20000, r[0] - 10000, 'owner', 'Please carry on with the task and tell me when it is ready.', true, id + ':o' + ri]);
      steps.push(...makeSteps(id + ':r' + ri, r[0], r[1], { manager: true }).map((x, k) => [x[0], x[1], x[2], x[3], x[4], id + ':' + ri + '-' + k]));
    });
    waits.forEach((w, wi) => steps.push([w[0], w[0] + 8000, 'ask', 'Which of the two options do you prefer?', true, id + ':w' + wi]));
    day.steps[id] = steps.sort((a, b) => a[0] - b[0]);

    // Helpers: the Search team gets a crowd so that the extra seats show up.
    const nEmps = di === 4 ? 10 : 4 + Math.floor(rnd() * 3);
    for (let e = 0; e < nEmps; e++) {
      const run = pick(runs);
      const eStart = run[0] + between(2, 40) * MIN;
      const eEnd = di === 4 ? run[0] + 40 * MIN + between(4, 20) * MIN : Math.min(run[1] + 2 * MIN, eStart + between(6, 35) * MIN);
      const eid = id + '-e' + e;
      const bad = rnd() < 0.08 ? pick(['failed', 'cancelled']) : 'completed';
      day.emps.push({
        id: eid, dept: id, title: pick(s.tasks).replace(/^\w/, (c) => c.toLowerCase()), role: pick(ROLES), model: rnd() < 0.7 ? s.model : pick(MODELS),
        start: Math.round(eStart), end: Math.round(eEnd), status: bad,
      });
      day.steps[eid] = makeSteps(eid, eStart, eEnd, { streak: e === 1 && di % 2 === 0, slow: e === 2 });
    }

    // Pull requests and tokens.
    if (s.kind !== 'ceo') {
      const nPr = 1 + Math.floor(rnd() * 3) + (di === 0 ? 1 : 0);
      for (let p = 0; p < nPr; p++) {
        const merged = rnd() < 0.7;
        const at = Math.round(between(runs[0][1], runs[runs.length - 1][1]));
        dept.prs.push({ number: ++prNumber, title: pick(PR_TITLES), state: merged ? 'merged' : rnd() < 0.2 ? 'closed' : 'open', url: 'https://example.com/demo/pull/' + prNumber, mergedAt: merged ? at : null });
      }
    }
    runs.forEach((r) => {
      for (let tt = r[0] + 5 * MIN; tt < r[1]; tt += 5 * MIN) dept.tokens.push([Math.round(tt), Math.round(between(900, 5200))]);
    });
    day.depts.push(dept);
  });
  return day;
}
