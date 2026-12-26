const app = document.getElementById('app');
const VIEWS = [['home', 'Overview'], ['server', 'Servers'], ['chat', 'Chat apps'], ['more', 'Extras']];
const GUIDE = 'https://github.com/alicenir/PocketArr/blob/main/docs/CONNECT.md';

// Small helpers

/** Builds an element. Text is always text, never HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}
const outside = (link, className = '') => el('a', { href: link[1], target: '_blank', rel: 'noreferrer', className }, link[0]);
const icon = () => el('img', { src: '/icon.png', alt: '', className: 'icon' });

/** Reads **bold**, `code`, [links](https://...) and lines that start with "- ". */
function rich(text) {
  const inline = (line) => line.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:[^)]+\))/).map((part) => {
    const link = /^\[([^\]]+)\]\((https:[^)]+)\)$/.exec(part);
    if (link) return outside([link[1], link[2]]);
    if (part.startsWith('**')) return el('strong', {}, part.slice(2, -2));
    if (part.startsWith('`')) return el('code', {}, part.slice(1, -1));
    return part;
  });
  const lines = text.split('\n');
  return lines.map((line, i) => (line.startsWith('- ') ? el('div', { className: 'choice' }, inline(line.slice(2))) : [i > 0 && !lines[i - 1].startsWith('- ') && ' ', inline(line)]));
}

async function call(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    return { error: "PocketArr doesn't answer. Is it running?" };
  }
  if (response.status === 401) {
    showEnter('password', 'Please sign in again.');
    return { error: 'Please sign in again.', left: true };
  }
  return response.json().catch(() => ({ error: 'Something went wrong. Look at the log of PocketArr.' }));
}

// What the page knows

let state = null;
let status = null;
let timer;
/** Typed but not saved yet, so that looking at another section loses nothing. */
let drafts = {};
/** Parts of the current screen that follow the status. */
let live = [];

const isFilledIn = (g) => g.isUsed;
const inSection = (id) => state.groups.filter((g) => g.section === id);
const serviceOf = (id) => status?.services?.find((s) => s.id === id);

/** Keeps a part of the screen up to date, and redraws it only when `facts` change so nobody loses their place. */
function follow(facts, draw) {
  const box = el('div');
  let last;
  const update = () => {
    const now = JSON.stringify(facts() ?? null);
    if (now === last && !now.includes('"qr":true')) return;
    last = now;
    box.replaceChildren(...[draw()].flat().filter(Boolean));
  };
  live.push(update);
  update();
  return box;
}

async function look() {
  if (document.hidden) return;
  const now = await call('/api/status');
  if (now.left || !state) return;
  status = now;
  if (!now.error && !now.adminCode && now.running) state.hasAdmin = true;
  for (const update of live) update();
  if (now.services?.some((s) => s.waiting)) setTimeout(look, 2000);
}
function watch(seconds) {
  clearInterval(timer);
  timer = setInterval(look, seconds * 1000);
  void look();
}

// Signing in

function showEnter(kind, message = '') {
  clearInterval(timer);
  state = status = null;
  drafts = {};
  const first = kind === 'code';
  const error = el('p', { className: 'bad', role: 'alert' }, message);
  const code = el('input', { id: 'code', required: true, autocomplete: 'off', spellcheck: false });
  const password = el('input', { id: 'password', type: 'password', required: true, autocomplete: first ? 'new-password' : 'current-password', ...(first ? { minLength: 10 } : {}) });
  const button = el('button', { className: 'main' }, first ? 'Save password' : 'Sign in');
  const submit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    const answer = await call('/api/enter', { code: code.value, password: password.value });
    button.disabled = false;
    if (answer.error) error.textContent = answer.error;
    else await open();
  };
  app.replaceChildren(el('main', { className: 'enter' }, el('form', { className: 'card', onsubmit: submit },
    el('img', { src: '/logo.png', alt: first ? '' : 'PocketArr', className: 'logo' }),
    first && el('h1', {}, 'Welcome to PocketArr'),
    first && el('p', {}, 'First, choose a password for this page.'),
    first && el('div', { className: 'field' }, el('label', { htmlFor: 'code' }, 'Code from the log'), code,
      el('p', { className: 'hint' }, 'In Portainer, open the PocketArr container, then Logs. Otherwise run ', el('code', {}, 'docker compose logs pocketarr'), '.')),
    el('div', { className: 'field' }, el('label', { htmlFor: 'password' }, first ? 'New password' : 'Password'), password, first && el('p', { className: 'hint' }, 'At least 10 characters.')),
    error, button)));
  (first ? code : password).focus();
}

// One service

const badge = (g) => el('span', { className: `badge ${g.id}`, 'aria-hidden': 'true' }, g.title[0]);

function chip(g) {
  const service = serviceOf(g.id);
  if (!isFilledIn(g)) return el('span', { className: 'chip' }, 'Not set up');
  if (!service) return el('span', { className: 'chip' }, 'Checking…');
  if (service.waiting) return el('span', { className: 'chip' }, 'Connecting…');
  return el('span', { className: `chip ${service.ok ? 'good' : 'bad'}` }, service.ok ? '✓ Connected' : service.qr || service.expired ? 'Link the phone' : '✗ Problem');
}

/** How a service is doing, with a QR code to scan when it needs one. */
function answerOf(s) {
  const parts = [el('p', { className: s.ok ? 'good' : s.waiting ? 'quiet' : s.qr ? '' : 'bad' }, s.text, s.link && ' ', s.link && outside(s.link))];
  if (s.qr) parts.push(el('img', { className: 'qr', alt: 'QR code to scan with WhatsApp', src: `/api/qr?${Date.now()}` }));
  if (s.expired) {
    const button = el('button', {
      type: 'button',
      onclick: async () => {
        button.disabled = true;
        button.textContent = 'Getting a code…';
        const { error } = await call('/api/new-qr', {});
        if (error) { button.disabled = false; button.textContent = 'Try again'; button.after(el('p', { className: 'bad' }, error)); }
        else setTimeout(look, 4000);
      },
    }, 'Get a new QR code');
    parts.push(button);
  }
  return parts;
}

/** Steps, fields and buttons for one service. `saved` runs after a successful save. */
function serviceForm(g, saved) {
  const controls = new Map();
  const fields = g.fields.map((f) => {
    const id = `f-${f.name}`;
    const control = f.options
      ? el('select', { id, disabled: f.fixed, onchange: () => { drafts[f.name] = control.value; refresh(); } }, f.options.map(([value, label]) => el('option', { value }, label)))
      : el('input', {
        id, type: f.secret ? 'password' : 'text', disabled: f.fixed, autocomplete: f.secret ? 'new-password' : 'off', spellcheck: false,
        placeholder: f.secret && f.isSet ? (f.fixed ? '••••••••' : 'Saved. Type to replace it.') : f.placeholder ?? '',
        oninput: () => { drafts[f.name] = control.value; },
      });
    const wanted = drafts[f.name] ?? (f.value || (f.options ? f.options[0][0] : ''));
    // A model from the full list, chosen earlier.
    if (f.models && !f.options.some(([value]) => value === wanted)) control.append(el('option', { value: wanted }, wanted));
    control.value = wanted;
    const all = f.models && !f.fixed && el('button', { type: 'button', className: 'link', onclick: () => void loadModels(f, control, all) }, 'Load all models');
    const eye = f.secret && !f.fixed && el('button', {
      type: 'button', className: 'link', 'aria-label': `Show ${f.label}`,
      onclick: () => { const hidden = control.type === 'password'; control.type = hidden ? 'text' : 'password'; eye.textContent = hidden ? 'Hide' : 'Show'; },
    }, 'Show');
    const hint = f.fixed ? 'Set in .env or Portainer. Change it there.' : f.hint;
    if (hint) control.setAttribute('aria-describedby', `${id}-hint`);
    const box = el('div', { className: 'field' }, el('div', { className: 'label' }, el('label', { htmlFor: id }, f.label), eye, all), control, hint && el('p', { className: 'hint', id: `${id}-hint` }, hint));
    controls.set(f.name, { f, box, control });
    return box;
  });

  const steps = el('ol', { className: 'steps' });
  const showSteps = (list) => { steps.hidden = !list?.length; steps.replaceChildren(...(list ?? []).map((step) => el('li', {}, rich(step)))); };
  showSteps(g.steps);

  /** Some fields and steps only matter for one way to connect. */
  function refresh() {
    for (const { f, box, control } of controls.values()) {
      if (f.when) box.hidden = controls.get(f.when[0]).control.value !== f.when[1];
      if (f.steps) showSteps(f.steps[control.value]);
    }
  }
  refresh();

  const result = el('div', { className: 'result', role: 'status' });
  const say = (className, ...parts) => result.replaceChildren(el('p', { className }, ...parts));
  const values = () => {
    const changed = {};
    for (const { f } of controls.values()) {
      if (f.fixed || drafts[f.name] === undefined) continue;
      const value = drafts[f.name].trim();
      // An empty key means "leave the saved one alone".
      if (f.secret && !value) continue;
      changed[f.name] = f.name.endsWith('_URL') && value && !/^https?:\/\//i.test(value) ? `http://${value}` : value;
    }
    return changed;
  };
  const busy = async (work) => {
    for (const b of buttons.querySelectorAll('button')) b.disabled = true;
    await work();
    for (const b of buttons.querySelectorAll('button')) b.disabled = false;
  };
  async function loadModels(f, control, button) {
    button.disabled = true;
    say('quiet', 'Loading the models…');
    const answer = await call('/api/models', { values: values() });
    button.disabled = false;
    if (answer.left) return;
    if (answer.error) return say('bad', answer.error);
    const chosen = control.value;
    const list = answer.models.map((m) => [m.id, m.label]);
    if (!list.some(([value]) => value === chosen)) list.unshift(f.options.find(([value]) => value === chosen) ?? [chosen, chosen]);
    control.replaceChildren(...list.map(([value, label]) => el('option', { value }, label)));
    control.value = chosen;
    say('quiet', `${answer.models.length} models are in the list now.`);
    control.focus();
  }
  async function save(changes) {
    say('quiet', 'Saving…');
    const answer = await call('/api/save', { values: changes });
    if (answer.left) return;
    if (!answer.saved) return say('bad', answer.error ?? `Not saved. ${answer.problems.join('. ')}.`);
    for (const name of controls.keys()) delete drafts[name];
    state = answer.state;
    await look();
    saved(g.id);
  }
  const testAndSave = () => busy(async () => {
    const changes = values();
    if (g.canTest && controls.get('WHATSAPP_MODE')?.control.value !== '') {
      say('quiet', 'Testing…');
      const r = await call('/api/test', { group: g.id, values: changes });
      if (r.left) return;
      if (!r.ok && !r.qr && !r.expired) {
        say('bad', r.error ?? r.text);
        if (!r.error && Object.keys(changes).length) result.append(el('button', { type: 'button', className: 'link', onclick: () => busy(() => save(changes)) }, 'Save anyway'));
        return;
      }
    }
    await save(changes);
  });
  const removable = isFilledIn(g) && g.fields.some((f) => !f.fixed && f.isSet) && !g.fields.some((f) => f.fixed && f.isSet);
  let sure = false;
  const remove = removable && el('button', {
    type: 'button', className: 'link',
    onclick: () => {
      if (!sure) { sure = true; remove.textContent = `Yes, remove ${g.title}`; return; }
      void busy(() => save(Object.fromEntries(g.fields.map((f) => [f.name, null]))));
    },
  }, 'Remove');
  const buttons = el('div', { className: 'row' }, el('button', { className: 'main' }, g.canTest ? 'Test and save' : 'Save'), remove);

  return el('form', { className: 'service', noValidate: true, onsubmit: (event) => { event.preventDefault(); void testAndSave(); } },
    steps, fields, buttons, result,
    follow(() => isFilledIn(g) && serviceOf(g.id), () => {
      const s = isFilledIn(g) && serviceOf(g.id);
      return s && el('div', { className: 'now' }, el('strong', {}, 'Right now'), answerOf(s));
    }),
    g.id === 'whatsapp' && g.fields[0].fixed && el('p', { className: 'hint' }, 'Not using WhatsApp? In Portainer, change the stack to the file portainer/docker-compose.yml. Your other settings stay.'));
}

function serviceCard(g, open, saved) {
  const body = el('div', { className: 'body' });
  const card = el('details', { className: 'card', open, id: `s-${g.id}` },
    el('summary', {}, badge(g), el('span', { className: 'name' }, el('strong', {}, g.title), el('span', { className: 'quiet' }, g.help)),
      g.id !== 'language' && follow(() => [isFilledIn(g), serviceOf(g.id)?.ok, serviceOf(g.id)?.waiting, serviceOf(g.id)?.qr, serviceOf(g.id)?.expired], () => chip(g))),
    body);
  const fill = () => { if (card.open && !body.firstChild) body.append(serviceForm(g, saved)); };
  card.addEventListener('toggle', fill);
  fill();
  return card;
}

// Screens

function show(view) {
  live = [];
  if (view === 'start') return showStart();
  if (!VIEWS.some(([id]) => id === view)) view = 'home';
  const tabs = VIEWS.map(([id, label]) => el('a', { href: `#${id}`, ...(id === view ? { 'aria-current': 'page' } : {}) }, label));
  const page = el('main', {});
  app.replaceChildren(
    el('header', {}, el('a', { href: '#home', className: 'brand' }, icon(), 'PocketArr'), el('nav', { 'aria-label': 'Sections' }, tabs),
      el('div', { className: 'tools' }, el('a', { href: '#start' }, 'Quick start'), el('button', { type: 'button', className: 'link', onclick: async () => { await call('/api/leave', {}); await open(); } }, 'Sign out'))),
    page);
  if (view === 'home') return showHome(page);
  const text = {
    server: ['Servers', 'Where your movies and shows come from. You need at least one of these.'],
    chat: ['Chat apps', 'Where people talk to the bot. One is enough, and you can use all three.'],
    more: ['Extras', 'You can leave these alone.'],
  }[view];
  const wanted = new URLSearchParams(location.hash.split('?')[1]).get('open');
  const groups = inSection(view);
  page.append(el('h1', {}, text[0]), el('p', { className: 'lead' }, text[1]),
    ...groups.map((g) => serviceCard(g, g.id === wanted || (!wanted && view !== 'more' && !groups.some(isFilledIn) && g === groups[0]), (id) => { location.replace(`#${view}?open=${id}`); show(view); })));
  if (wanted) document.getElementById(`s-${wanted}`)?.scrollIntoView({ block: 'nearest' });
}

const adminBox = () => status?.adminCode && el('div', { className: 'card admin' },
  el('strong', {}, 'Make yourself the admin'),
  el('p', {}, 'Send this code to your bot in a private chat. It works once.'),
  el('code', { className: 'big' }, status.adminCode),
  openBots());
const openBots = () => {
  const links = (status?.services ?? []).filter((s) => s.link && s.ok && s.id === 'telegram').map((s) => outside(s.link, 'button'));
  return links.length > 0 && el('div', { className: 'row' }, links);
};

const TALK = [
  ['Dune', 'Find a movie or show. You can also write “season 2 of Severance in 4K”.'],
  ['/queue', 'See what is downloading'],
  ['/requests', 'See what you asked for'],
  ['/quality', 'Set your own default quality'],
  ['/invite Dana', 'Get a code that lets someone else in'],
  ['/pending', 'Approve or decline requests'],
  ['/settings', 'Turn approval on or off, and set weekly limits'],
];
const talkTable = (rows = TALK) => el('dl', { className: 'talk' }, rows.map(([word, meaning]) => el('div', {}, el('dt', {}, el('code', {}, word)), el('dd', {}, meaning))));

function showHome(page) {
  page.append(
    follow(() => status, () => {
      if (!status) return el('p', { className: 'quiet' }, 'Checking your connections…');
      if (status.error) return el('p', { className: 'bad' }, status.error);
      const broken = status.services.filter((s) => !s.ok && !s.waiting);
      const title = !status.running ? 'Not running yet' : broken.length ? 'Running, but something needs attention' : 'Everything is working';
      return [
        el('h1', { className: 'state' }, el('span', { className: `dot ${!status.running || broken.length ? 'warn' : 'fine'}`, 'aria-hidden': 'true' }), title),
        !status.running && el('div', { className: 'card' }, el('p', {}, `Still to do: ${state.problems.join('. ')}.`), el('a', { href: '#start', className: 'button main' }, 'Continue the quick start')),
        adminBox(),
        status.services.length > 0 && el('ul', { className: 'card list' }, status.services.map((s) => {
          const g = state.groups.find((x) => x.id === s.id);
          return el('li', {}, badge(g), el('div', {}, el('strong', {}, s.title), answerOf(s)), el('a', { href: `#${g.section}?open=${g.id}`, 'aria-label': `Settings for ${s.title}` }, 'Settings'));
        })),
      ];
    }),
    el('h2', {}, 'What you can send the bot'),
    el('div', { className: 'card' }, talkTable(), el('p', { className: 'hint' }, 'On WhatsApp, leave out the slash. ', outside(['All commands and help', GUIDE]))));
}

// Quick start

const STEPS = ['Servers', 'Chat app', 'Admin', 'Try it'];
/** Servers the quick start doesn't open by itself. */
const OPTIONAL = ['seerr', 'sabnzbd'];
let step = 0;
let picked = null;

function showStart() {
  live = [];
  const go = (to) => { step = to; showStart(); scrollTo(0, 0); };
  const leave = () => { try { localStorage.setItem('quick-start', 'done'); } catch { /* Private window. */ } location.hash = '#home'; };
  const again = () => showStart();
  const page = el('main', { className: 'start' },
    el('ol', { className: 'progress', 'aria-label': 'Steps' }, STEPS.map((name, i) => el('li', { className: i < step ? 'past' : i === step ? 'here' : '', ...(i === step ? { 'aria-current': 'step' } : {}) }, el('span', {}, i < step ? '✓' : i + 1), name))));
  app.replaceChildren(el('header', {}, el('span', { className: 'brand' }, icon(), 'PocketArr'), el('div', { className: 'tools' }, el('button', { type: 'button', className: 'link', onclick: leave }, 'Skip the quick start'))), page);
  const foot = (next, ready, why) => page.append(el('div', { className: 'foot' },
    step > 0 ? el('button', { type: 'button', onclick: () => go(step - 1) }, 'Back') : el('span'),
    !ready && el('p', { className: 'hint' }, why),
    el('button', { type: 'button', className: 'main', disabled: !ready, onclick: () => (step < STEPS.length - 1 ? go(step + 1) : leave()) }, next)));

  if (step === 0) {
    const servers = inSection('server');
    const next = servers.find((g) => !isFilledIn(g) && !OPTIONAL.includes(g.id));
    page.append(el('h1', {}, 'Connect your servers'), el('p', { className: 'lead' }, 'PocketArr passes requests on to Radarr for movies and Sonarr for shows. Fill in the ones you use.'),
      ...servers.map((g) => serviceCard(g, g === next, again)));
    foot('Next: chat app', servers.some((g) => g.id !== 'sabnzbd' && isFilledIn(g)), 'Connect at least one server to go on.');
  } else if (step === 1) {
    const chats = inSection('chat');
    picked ??= chats.find((g) => isFilledIn(g))?.id ?? null;
    const g = chats.find((x) => x.id === picked);
    page.append(el('h1', {}, 'Choose a chat app'), el('p', { className: 'lead' }, 'Not sure? Take Telegram. You can add the others later.'),
      el('div', { className: 'pick' }, chats.map((x) => el('button', { type: 'button', className: 'card', 'aria-pressed': String(x.id === picked), onclick: () => { picked = x.id; showStart(); } },
        badge(x), el('strong', {}, x.title), el('span', { className: 'quiet' }, x.help), isFilledIn(x) && el('span', { className: 'chip good' }, '✓ Filled in')))),
      g ? el('section', { className: 'card' }, el('h2', {}, `Set up ${g.title}`), serviceForm(g, again)) : '');
    foot('Next: become the admin', state.running, chats.some(isFilledIn) ? `Still to do: ${state.problems.join('. ')}.` : 'Connect a chat app to go on.');
  } else if (step === 2) {
    page.append(el('h1', {}, 'Become the admin'), el('p', { className: 'lead' }, 'The bot answers only people with a code. This first one is yours.'),
      follow(() => [status, state.hasAdmin], () => {
        if (state.hasAdmin) return el('div', { className: 'card' }, el('p', { className: 'good' }, '✓ Your bot has an admin.'));
        if (!status?.adminCode) return el('p', { className: 'quiet' }, 'Getting your code…');
        const uses = (id) => status.services.some((s) => s.id === id);
        return [
          el('ol', { className: 'card steps' },
            el('li', {}, uses('whatsapp') && !uses('telegram') && !uses('discord') ? 'From your own phone, open a chat with the spare number.' : 'Open a private chat with your bot.', openBots()),
            uses('telegram') && el('li', {}, 'In Telegram, press ', el('strong', {}, 'Start'), '. The bot asks for a code.'),
            el('li', {}, 'Send this code', uses('discord') && [' (in Discord, write ', el('code', {}, '/join'), ' before it)'], ':', el('div', {}, el('code', { className: 'big' }, status.adminCode))),
            el('li', {}, 'The bot welcomes you, and this page notices by itself.')),
          ...status.services.filter((s) => !s.ok).map((s) => el('div', { className: 'card' }, el('strong', {}, s.title), answerOf(s))),
        ];
      }));


    let drawn = null;
    const update = () => {
      if (drawn === state.hasAdmin) return;
      drawn = state.hasAdmin;
      page.querySelector('.foot')?.remove();
      foot('Next: try it', drawn, 'Waiting for your code to arrive…');
    };
    live.push(update);
    update();
    return watch(3);
  } else {
    page.append(el('h1', {}, 'You are ready'), el('p', { className: 'lead' }, 'Send your bot the name of a movie, pick the right one and add it. The bot tells you when it is ready to watch.'),
      el('div', { className: 'card' }, talkTable()),
      el('h2', {}, 'Let others in'),
      el('div', { className: 'card' }, el('ol', { className: 'steps' },
        el('li', {}, 'Send your bot ', el('code', {}, '/invite Dana'), '. You get a code, and a link for Telegram.'),
        el('li', {}, 'Pass it on to Dana. It works once, within 7 days.'),
        el('li', {}, 'Requests from others wait for your yes. Turn that off with ', el('code', {}, '/settings'), '.'))));
    foot('Finish', true);
  }
  watch(15);
}

// Start

const route = () => {
  if (!state) return;
  const view = location.hash.slice(1).split('?')[0];
  if (view === 'start') step = !inSection('server').some(isFilledIn) ? 0 : !state.running ? 1 : !state.hasAdmin ? 2 : 0;
  show(view);
  if (view !== 'start') watch(15);
};
addEventListener('hashchange', route);

async function open() {
  const answer = await call('/api/state');
  if (answer.enter) return showEnter(answer.enter);
  if (answer.error) return app.replaceChildren(el('main', {}, el('p', { className: 'bad' }, answer.error)));
  state = answer;
  let skipped = false;
  try { skipped = localStorage.getItem('quick-start') === 'done'; } catch { /* Private window. */ }
  if (!location.hash && !state.hasAdmin && !skipped) location.replace('#start');
  route();
}
void open();
