// Turns raw steps (commands, tool names, file paths, technical notes) into short, friendly sentences,
// and thread titles into team names. Pure functions: the same step always gives the same sentence.
// Commands, paths, tool names and search terms never leave this file.

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13; // spread: neighbours get different lines
  return h >>> 0;
}
const pick = (list, seed) => list[hash(seed) % list.length];

// ---------- what a person says, by kind of work. {t} is the subject; the "On" lines are used when one is known ----------

const LINES = {
  test: ['Let me see if everything still works.', 'Test time! Nobody breathe.', 'Poking it with a stick to see if it breaks.', 'Trying hard to break it, on purpose.', 'Fingers crossed, checking it all again.', 'Trust is good, testing is better.'],
  testOn: ['Testing {t}. Fingers crossed!', 'All well with {t}? Let\'s see.', 'Giving {t} a good shake.', 'Trying to break {t}, on purpose.'],
  testBad: ['Ouch, that one broke. Back to the desk!', 'Red lights! Let me see what went wrong.', 'Well, that did not go as planned.', 'Found a problem. Better now than later!'],
  check: ['Checking my spelling.', 'Proofreading the whole thing.', 'Checking that all the pieces fit.', 'Dotting the i\'s and crossing the t\'s.'],
  build: ['Putting all the pieces together.', 'Assembling it. Where did that screw go?', 'Building the whole thing from scratch.', 'Baking it. Please do not open the oven.'],
  finish: ['All good? Then in it goes!', 'Putting the finished work on the shelf.', 'Last check, then this one is done.', 'Wrapping this up with a bow.'],
  share: ['Sending my work to the others.', 'Off it goes!', 'Sharing this before my coffee gets cold.'],
  save: ['Saving my work. Better safe than sorry.', 'Locking in this version.', 'Saved! I can sleep tonight.'],
  compare: ['What changed since last time?', 'Comparing the old and the new.', 'Retracing my steps.', 'Who moved my things? Oh, that was me.'],
  sync: ['Catching up with what the others did.', 'Fetching the latest from the team.', 'Any news from the other rooms?'],
  board: ['Looking at the to-do board.', 'Reading the notes on this job.', 'Keeping the to-do board tidy.', 'What was I asked to do, exactly?'],
  online: ['Trying it out on the website.', 'Knocking on the website\'s door.', 'Is the site awake? Hello?', 'Checking that the site says hi back.'],
  servers: ['Looking in on the servers.', 'Checking the engine room.', 'Listening to the servers hum.'],
  data: ['Counting things. One, two, three...', 'Looking it up in the big book.', 'Digging through the filing cabinet.'],
  search: ['Now where did I put that?', 'Looking for clues.', 'Hunting through the drawers.', 'It must be here somewhere...', 'Following a trail of breadcrumbs.', 'Detective hat on.'],
  searchOn: ['Looking for everything about {t}.', 'Who knows something about {t}?', 'Searching for clues about {t}.'],
  read: ['Reading up on how this works.', 'Reading the small print.', 'Hmm, interesting...', 'Going through my notes.', 'So that is how it works!', 'Let me take a closer look.'],
  readOn: ['Reading up on {t}.', 'Let me take a closer look at {t}.', 'What is the story with {t}?', 'Studying {t}.'],
  edit: ['Making it better, one line at a time.', 'A little change here...', 'Typing, typing, typing.', 'Fixing this up nicely.', 'Tightening a few screws.'],
  editOn: ['Working on {t}.', 'Giving {t} some love.', 'Polishing {t}.', 'Tightening the screws on {t}.', 'Making {t} better.'],
  write: ['Writing this down so nobody forgets.', 'Dear diary, today I fixed things.', 'Putting it in writing.', 'Writing up what we found.'],
  wait: ['Waiting for my turn. Tum tee tum...', 'Watching the kettle boil.', 'Any minute now...', 'Good things take time.'],
  ask: ['Boss, I need you for a second!', 'Quick question for you!', 'Which way do we go, boss?', 'Hand up! I need an answer.'],
  hire: ['I know just the person for this.', 'Getting a colleague to help.', 'Teamwork! Who is free?', 'Handing this one to an expert.'],
  talk: ['Having a word with a colleague.', 'Passing on a message.', 'Psst, got a minute?'],
  hear: ['Got a message. Let me read it.', 'News from a colleague!', 'Ah, an update. Thanks!'],
  task: ['New task for me? On it!', 'Got it, I\'m on the case.', 'Rolling up my sleeves.', 'Reporting for duty!'],
  browse: ['Clicking through the app like a customer.', 'Taking the app for a spin.', 'What happens if I press this?', 'Looking at it with fresh eyes.'],
  look: ['Looking at a picture of the screen.', 'Does this look right to you?', 'Checking how it looks.'],
  web: ['Looking something up online.', 'The internet must know this.', 'Just a quick search. No cat videos.'],
  plan: ['Making a plan.', 'Ticking off my to-do list.', 'First this, then that...'],
  open: ['Getting the right tool from the shed.', 'Opening my toolbox.', 'Looking up how we do this here.'],
  offer: ['Ready for a second pair of eyes!', 'Here is my work, please have a look.', 'Handing it in for a check.'],
  err: ['Oops! Let me try that again.', 'That was not supposed to happen.', 'Hmm, that did not work. Plan B!', 'Who put that banana peel there?'],
  think: ['Hmm, let me think...', 'What would the customer want here?', 'There must be a simple way.', 'Thinking cap on.', 'Wait, I have an idea.', 'One step at a time.', 'Let me go over this once more.', 'What am I missing?'],
  say: ['On to the next bit.', 'A quick word on how it is going.', 'Moving right along.', 'Let me tell you where we are.'],
  work: ['Busy, busy, busy.', 'Doing a bit of magic.', 'Pulling a few levers.', 'Almost got it...', 'Just a quick little job.'],
};
// Thoughts and remarks that are too technical to repeat: something on the same subject in plain words.
const MOODS = [
  [/review|verdict|finding|\bnits?\b/i, ['What did the reviewer think?', 'A second pair of eyes never hurts.', 'Let me go through the feedback.']],
  [/\b(?:fail|failed|failing|red|broke|broken|error|crash)/i, ['Something is off. I will find it.', 'Now where is the troublemaker?', 'Why did that go wrong?']],
  [/\b(?:merge|merged|land|release|deploy)/i, ['Getting this one over the line.', 'Is this one ready to go out?', 'Thinking about the last bit.']],
  [/\b(?:wait|waiting|queue|running in the background|still going)\b/i, ['Waiting for my turn. Tum tee tum...', 'Patience is a virtue, they say.']],
  [/\b(?:test|tests|suite|coverage)\b/i, ['How do I prove that this works?', 'This needs a good test.', 'Better check that twice.']],
  [/\b(?:bug|fix|root cause)\b/i, ['Where are you hiding, little bug?', 'How do I fix this properly?', 'Let me get to the bottom of this.']],
  [/\b(?:plan|next step|first|brief|split)\b/i, ['Right, what is the plan?', 'First this, then that...', 'Let me line up the next steps.']],
  [/\b(?:read|check|look|search|compar)/i, ['Let me look into that.', 'I want to be sure about this.', 'Checking before I touch anything.']],
];
// Every person has a temper, which shows now and then.
const QUIPS = [
  ['I love this job.', 'This is fun!', 'Best day ever!'],
  ['No rush.', 'Deep breath.', 'Slow and steady.'],
  ['Then coffee.', 'Need more coffee.', 'Where is my mug?'],
  ['The suspense!', 'What a day!', 'Drum roll, please...'],
  ['Elementary.', 'Fascinating.', 'How curious.'],
  ['Back in my day...', 'Seen it all before.', 'Where are my glasses?'],
];
const QUIP_KINDS = new Set(['check', 'build', 'share', 'save', 'compare', 'sync', 'searchOn', 'readOn', 'editOn', 'testOn', 'edit', 'browse', 'online']);

function say(kind, [actor, step], topic = '') {
  const key = topic && LINES[kind + 'On'] ? kind + 'On' : kind;
  const line = pick(LINES[key], `${actor}|${step}`).replace('{t}', topic);
  const quip = QUIP_KINDS.has(key) && /[.!]$/.test(line) && hash(`quip|${actor}|${step}`) % 5 === 0;
  const both = quip ? `${line} ${pick(pick(QUIPS, actor), `${step}|${actor}`)}` : line;
  return both.length <= 60 ? both : line; // two lines in a bubble
}

// ---------- the subject, from a file name ----------

const FILE = /[\w.~:@$[\]()\\/-]+\.(?:tsx?|jsx?|mjs|cjs|css|scss|html|sql|prisma|py|go|rs|java|kt|swift|rb|php|vue|svelte)\b/g;
// Words of a file name that say nothing about the subject.
const DULL = new Set(('test tests spec real db rdb e2e unit index main app page pages layout route routes router service services controller controllers util utils helper helpers lib libs support common shared types type '
  + 'guard baseline meta config core src dist server client api hook hooks use component components module modules model models schema migration migrations script scripts data fix fixes edit tmp temp scratchpad reports report '
  + 'body comment draft review delta final note notes handoff brief readme changelog claude agents agent orchestrate skill skills new old check checks run live look patch todo golden snapshot mock mocks fixture fixtures seed '
  + 'setup env package lock tsconfig eslint jest vitest info code list lists form view views item items dialog modal panel panels card cards writers reader dump keys out output log build base default office public '
  + 'characterization integration regression race error mapping matrix flow flows probe debug find grep count2 shot shots query sql html the and for with not '
  + 'related middleware auth authz policy crud socket context cross tenant queries generate serialize registry state transition transitions legacy gri ord kpi intervals handler handlers webhook webhooks presence selftest '
  + 'batch batched loop write read apply merge mask del next set handle content unknown wait resume create current direct reverse same others stats worker parse join joins crypto token tokens cache store factory factories '
  + 'deleters rto tail shell prefs locales text style source work cam events path visual gone critical announce local stack duplicate blocks require gating ghost soft wide cold retired sprites world').split(' '));
const PRIVATE = /[\\/](?:\.[\w-]+|scratchpad|reports|te?mp|gate|memory|skills|agents|commands|secrets)[\\/]/i;

export function topicOf(text) {
  for (const file of String(text ?? '').slice(0, 600).match(FILE) ?? []) {
    if (PRIVATE.test(file)) continue; // private notes and helper scripts are nobody's subject
    const base = file.split(/[\\/]/).at(-1);
    const words = base.replace(/\.\w+$/, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s._[\]()-]+/)
      .filter((w) => /^[a-zæøåäö]{3,14}$/.test(w) && /[aeiouyæøåäö]/.test(w) && !DULL.has(w));
    if (words.length && words.length <= 5) return 'the ' + words.slice(0, 2).join(' ');
  }
  return '';
}

// ---------- what a command does ----------

const READERS = /^(?:grep|egrep|rg|cat|sed|head|tail|less|ls|find|awk|wc|cut|sort|diff|jq|echo|printf)$/;
const KINDS = [ // the first hit in the whole command wins
  ['finish', /\b(?:land\.sh|gh pr merge)\b/],
  ['test', /\b(?:jt\.sh|rdb-lock(?:\.sh)?|check-receipt(?:\.\w+)?|slipway(?:\.sh)? (?:test|check)|(?:npm|pnpm|yarn)(?: run)? test|npx (?:jest|vitest|playwright)|jest|vitest|pytest|go test|cargo test|node --test|selftest\.sh)(?![\w-])/],
  ['check', /\b(?:tsc|typecheck|eslint|lint|prettier|check-[\w-]+\.sh)\b/],
  ['build', /\b(?:heavy\.sh|next build|run build|docker build|cargo build|make)\b/],
  ['finish', /\bgit merge\b/],
  ['offer', /\bgh pr (?:create|ready|edit)\b/],
  ['share', /\bgit push\b/],
  ['save', /\bgit (?:commit|add)\b/],
  ['servers', /\b(?:railway|kubectl|docker|vercel|heroku|railway-read\.sh)\b/],
  ['board', /\b(?:gh (?:issue|pr|api|run)|issue-[\w-]+\.sh)\b/],
  ['data', /\b(?:mysql|psql|sqlite3|redis-cli)\b/],
  ['online', /\b(?:curl|wget)\b/],
  ['sync', /\bgit (?:fetch|pull|rebase|worktree|clone)\b/],
];

export function commandKind(raw) {
  const cmd = String(raw ?? '');
  const writes = /<<-?\s*['"]?\w+/.test(cmd) || /\bsed -i|\bperl -p?i/.test(cmd);
  // Only the programs count: no pasted file, no text in quotes, no search pattern.
  const bare = cmd.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?(?:\n\1\b|$)/g, ' ').replace(/"(?:[^"\\]|\\.)*(?:"|$)|'[^']*(?:'|$)/g, ' ');
  const parts = bare.split(/&&|\|\||[;|\n&]/).map((p) => p.replace(/^[\s({]*(?:(?:\w+=\S*|do|then|if|while|until|!|timeout \d+\w?|bash)\s+|\w+=\S*$)*/, '').trim()).filter(Boolean);
  const heads = parts.map((p) => p.split(/\s+/)[0]);
  const active = parts.filter((_, i) => !READERS.test(heads[i])).join(' ; ');
  for (const [kind, re] of KINDS) if (re.test(active)) return kind;
  if (writes) return /\.md\b/.test(cmd.slice(0, 300)) ? 'write' : 'edit';
  if (/\bgit grep\b/.test(active) || heads.some((h) => /^(?:grep|egrep|rg|find)$/.test(h))) return 'search';
  if (/\bgit\b/.test(active)) return 'compare';
  if (/\b(?:sleep|wait)\b/.test(active)) return 'wait';
  if (heads.some((h) => READERS.test(h))) return 'read';
  return 'work';
}

// ---------- tools ----------

const TOOLS = [
  [/wait|status|poll|Monitor|ScheduleWakeup|TaskOutput/i, 'wait'],
  [/snapshot|screenshot/i, 'look'],
  [/preview|browser|chrome|computer|device/i, 'browse'],
  [/pull_request_(?:create|update)|link_pull/i, 'offer'],
  [/pull_request|issue|ci_/i, 'board'],
  [/launch|delegate|create_threads|^Agent$|^Task$/i, 'hire'],
  [/thread|SendMessage|send_to_user/i, 'talk'],
  [/railway|sentry|deploy/i, 'servers'],
  [/WebSearch|WebFetch|fetch/i, 'web'],
  [/AskUser|request_secret/i, 'ask'],
  [/ToolSearch|Skill/i, 'open'],
  [/Todo|progress|Plan/i, 'plan'],
  [/Grep|Glob|search/i, 'search'],
  [/Read/i, 'read'],
  [/Edit|Write/i, 'edit'],
];

// ---------- real sentences, when they are plain enough ----------

const JARGON = new RegExp('\\b(?:PRs?|commits?|committed|branch(?:es)?|merge[ds]?|merging|rebase|worktrees?|diffs?|lint(?:er|ing)?|typecheck|jest|tsc|repos?|repository|regex|grep|'
  + 'schemas?|prisma|endpoints?|null|undefined|suites?|handlers?|mutex|props?|enums?|goldens?|snapshots?|baselines?|ratchets?|stdin|stdout|stderr|npm|npx|git|node|bash|scripts?|subagents?|orchestrat\\w+|briefs?|prompts?|tokens?|caches?|cached|'
  + 'timeouts?|heredocs?|middleware|payloads?|async|queries|query|transactions?|deadlocks?|locks?|locked|cookies?|scratchpad|parameters?|arguments?|functions?|methods?|class(?:es)?|modules?|hooks?|refs?|rows?|columns?|tables?|keys?|fixtures?|mocks?|stubs?|asserts?|assertions?|'
  + 'imports?|exports?|refactor\\w*|runtime|backend|frontend|deploy\\w*|migrations?|guards?|tail|lines?|files?|folders?|flags?|env|config|logs?|codebase|batch(?:es)?|issues?|claims?|overlay|nits?|parked|matrix|harness|tools?|commands?|routes?|servers?|tests?|builders?|delta|patch\\w*|bytes?|strings?|loops?|callers?|crons?|jobs?|shells?|process(?:es)?|ids?)\\b', 'i');

// The first sentence that a person outside the trade understands, or ''.
const BRANDS = /\bi(?=Phone|Pad|OS)|\bmac(?=OS)/g; // capitals inside these words do not make them code
export function plainSentence(text, wanted = /[.!?]["']?$/) {
  const clean = String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|^#+\s*|^[-*]\s+/gm, '').replace(/\s+/g, ' ').trim();
  for (const s of clean.split(/(?<=[.!?])\s+/).slice(0, 8)) {
    if (s.length < 14 || s.length > 92 || !/^[A-ZÆØÅÄÖ"]/.test(s) || !wanted.test(s)) continue;
    if (/[`\\/_{}<>=$|*#@[\]…:]|[a-z][A-Z]|\w\.\w|--|\w-\w+-\w|\d{4,}|\b[A-Z]{1,3}\d|\b(?=[a-z]*\d)[a-z\d]{5,}\b/.test(s.replace(BRANDS, ''))) continue;
    if ((s.match(/\b[A-Z]{2,}\b/g) ?? []).some((w) => !/^(?:OK|PDF|QR)$/.test(w))) continue;
    if (!JARGON.test(s)) return s;
  }
  return '';
}

function feeling(text, kind, seed) {
  for (const [re, lines] of MOODS) if (re.test(text)) return pick(lines, seed.join('|'));
  return say(kind, seed);
}

// raw: {type, text, tool, ok, helper, fromUser}; seed: [actor id, step key]. -> [kind, sentence], or null for no step.
export function friendlyStep(raw, seed) {
  const text = String(raw.text ?? '');
  const withTopic = (kind) => say(kind, seed, ['search', 'read', 'edit'].includes(kind) ? topicOf(text) : '');
  switch (raw.type) {
    case 'user_message': {
      if (!raw.fromUser) return raw.helper ? ['say', say('task', seed)] : ['tool', say('hear', seed)];
      const note = text.replace(/\s+/g, ' ').trim();
      return ['owner', note ? `The boss says: "${note}"` : 'The boss left a note.'];
    }
    case 'assistant_message': return text.trim() ? ['say', plainSentence(text) || feeling(text.slice(0, 200), 'say', seed)] : null;
    case 'reasoning': return ['think', plainSentence(text) || feeling(text.slice(0, 200), 'think', seed)];
    case 'command_execution': {
      const kind = commandKind(text);
      if (kind === 'test') return ['test', raw.ok ? say('test', seed, topicOf(text)) : say('testBad', seed)];
      if (!raw.ok && !['search', 'read', 'compare'].includes(kind)) return ['run', say('err', seed)];
      return ['run', withTopic(kind)];
    }
    case 'file_change': return ['edit', /\.(?:md|txt)$/i.test(text) ? say('write', seed) : withTopic('edit')];
    case 'web_search': return ['web', say('web', seed)];
    case 'subagent': return ['tool', say('hire', seed)];
    case 'notification': return ['tool', say('hear', seed)];
    case 'user_input_request': case 'approval_request': case 'secret_request': return ['ask', plainSentence(text, /\?$/) || say('ask', seed)];
    case 'error': return ['err', say('err', seed)];
    default: {
      const name = String(raw.tool ?? '').replace(/^mcp__/, '');
      const kind = TOOLS.find(([re]) => re.test(name))?.[1] ?? 'work';
      if (kind === 'read' && /\.(?:png|jpe?g|gif|webp)\b/i.test(text)) return ['tool', say('look', seed)];
      return ['tool', withTopic(kind)];
    }
  }
}

// ---------- titles ----------

// A thread, helper or pull request title without numbers, codes and model names; '' when nothing readable is left.
export function plainTitle(title) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim()
    .replace(/^Batch\s+[A-Z]{1,3}\d{2,5}\b[^:]{0,14}(?::|$)/i, '').replace(/^\s*[a-z]+(?:\([^)]*\))?!?:\s+(?=\S)/, '')
    .replace(/\([^)]*[#\d][^)]*\)/g, '').replace(/\b(?:(?:for|of|on|to)\s+)?(?:the\s+)?(?:PRs?|pull request|issues?)\s*#?\d+/gi, '')
    .replace(/#\d+\s*,?/g, '').replace(/\b[A-Z]{1,3}\d+(?:-\d+)?\b/g, '').replace(/\b(?:Opus|Sonnet|Haiku|Fable)\b/gi, '')
    .replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/^[\s,.;:+-]+|[\s,.;:+-]+$/g, '').trim();
  if (t.length < 4 || !t.includes(' ') || /[`\\_{}<>=$|*@]|\w\/\w|[a-z][A-Z]/.test(t.replace(BRANDS, ''))) return '';
  return /^i[PO]/.test(t) ? t : t[0].toUpperCase() + t.slice(1);
}

const JOBS = {
  builder: 'Building the next piece', frontend: 'Working on how it looks', backend: 'Working behind the scenes', migration: 'Moving the data safely', tester: 'Testing everything twice',
  explorer: 'Finding out how things work', checker: 'Making sure it all works', writer: 'Writing it all down', helper: 'Helping out',
};
const REVIEWS = ['Checking the team\'s work', 'Being the second pair of eyes', 'Looking for mistakes before you do', 'Asking the difficult questions'];
export function helperTask(title, role) {
  const t = plainTitle(title);
  if (role === 'reviewer') return pick(REVIEWS, String(title));
  return !t || /\b(?:review|verdict|merge|commit|head)\b/i.test(t) ? JOBS[role] ?? JOBS.helper : t;
}

const TEAMS = [
  [/\b(?:returns?|refunds?)\b/i, 'The Returns Desk'],
  [/\b(?:shipping|shipments?|deliver\w*|freight|carriers?|dock)\b/i, 'The Shipping Crew'],
  [/\b(?:scan\w*|barcodes?|camera)\b/i, 'The Scanner Squad'],
  [/\b(?:e-?mails?|mailbox|inbox)\b/i, 'The Mail Room'],
  [/\b(?:notif\w*|alerts?|reminders?)\b/i, 'The Bell Ringers'],
  [/\b(?:log-?in|passwords?|sign-?in|sign-?up|roles?|permissions?|security|access)\b/i, 'The Key Keepers'],
  [/\b(?:pdfs?|print\w*|labels?|templates?)\b/i, 'The Print Shop'],
  [/\b(?:billing|invoices?|prices?|pricing|plans?|payments?|subscriptions?|tax|receipts?)\b/i, 'The Money Counters'],
  [/\b(?:kits?|bundles?|assembly)\b/i, 'The Kit Builders'],
  [/\b(?:count\w*|inventory|stock|shelf|bins?|warehouse)\b/i, 'The Stock Room'],
  [/\b(?:pick\w*|pack(?:ing|ed)?)\b/i, 'The Picking Crew'],
  [/\b(?:orders?|cart|checkout|purchas\w*|baskets?)\b/i, 'The Order Desk'],
  [/\b(?:customers?|crm|support|help)\b/i, 'Customer Care'],
  [/\b(?:delet\w*|remov\w*|clean\w*|old|legacy|unused|retir\w*)\b/i, 'The Cleanup Crew'],
  [/\b(?:imports?|exports?|sync\w*|migrat\w*|database|backfill)\b/i, 'The Data Movers'],
  [/\b(?:release|deploy\w*|launch|staging|production)\b/i, 'The Launch Team'],
  [/\b(?:demo|samples?|showcase)\b/i, 'The Showroom'],
  [/\b(?:search|lookup)\b/i, 'The Search Party'],
  [/\b(?:charts?|reports?|statistics?|dashboards?|analytics)\b/i, 'The Number Crunchers'],
  [/\b(?:speed|slow|fast\w*|performance)\b/i, 'The Speed Team'],
  [/\b(?:bluetooth|iphone|android|controller|devices?|wifi)\b/i, 'The Gadget Lab'],
  [/\b(?:games?|play\w*|steam)\b/i, 'The Game Room'],
  [/\b(?:flaky|tests?|bugs?|crash\w*|errors?)\b/i, 'The Bug Hunters'],
  [/\b(?:texts?|translat\w*|language|wording|docs?|documentation|copy)\b/i, 'The Wordsmiths'],
  [/\b(?:design|layout|buttons?|screens?|pages?|phone|mobile|icons?|colou?rs?|website)\b/i, 'The Design Studio'],
  [/\b(?:agents?|models?|setup|rules|tools?)\b/i, 'The Toolmakers'],
];
const SPARE = ['The Problem Solvers', 'The Night Owls', 'The Tinkerers', 'The Early Birds', 'The Fixers', 'The Coffee Club', 'The Dream Team', 'The Puzzle Club', 'The Busy Bees', 'The Trailblazers'];

// A name that fits the texts (in order of trust; the subject named first in a text wins) and that is not in `taken`.
export function teamName(texts, seed, taken = new Set()) {
  const fits = [];
  for (const t of texts) {
    const hits = TEAMS.map(([re, name]) => [String(t ?? '').search(re), name]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    for (const [, name] of hits) if (!fits.includes(name)) fits.push(name);
  }
  const from = hash(String(seed)) % SPARE.length;
  const free = [...fits.slice(0, 3), ...SPARE.slice(from), ...SPARE.slice(0, from)].find((n) => !taken.has(n));
  if (free) return free;
  for (let i = 2; ; i++) { const n = `${fits[0] ?? SPARE[from]} ${i}`; if (!taken.has(n)) return n; }
}
