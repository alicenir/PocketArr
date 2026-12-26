const main = document.getElementById('main');
const SECTIONS = [['server', 'Movie and show servers'], ['chat', 'Chat apps'], ['more', 'Optional']];

/** Builds an element. Text is always text, never HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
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

const outside = (link) => el('a', { href: link[1], target: '_blank', rel: 'noreferrer' }, link[0]);
const input = (id, props) => el('input', { id, autocomplete: 'off', spellcheck: false, ...props });

// Signing in

function showEnter(kind, message = '') {
  clearInterval(timer);
  const first = kind === 'code';
  const error = el('p', { className: 'bad', role: 'alert' }, message);
  const code = input('code', { required: true });
  const password = input('password', { type: 'password', required: true, autocomplete: first ? 'new-password' : 'current-password', ...(first ? { minLength: 10 } : {}) });
  const button = el('button', { className: 'main' }, first ? 'Save password' : 'Sign in');
  const submit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    const answer = await call('/api/enter', { code: code.value, password: password.value });
    button.disabled = false;
    if (answer.error) error.textContent = answer.error;
    else await open();
  };
  main.replaceChildren(el('form', { className: 'card enter', onsubmit: submit },
    el('h1', {}, first ? 'Welcome to PocketArr' : 'PocketArr'),
    first && el('p', {}, "Choose a password for this page. The code is in PocketArr's log and shows that this is your PocketArr."),
    first && el('div', { className: 'field' }, el('label', { htmlFor: 'code' }, 'Code from the log'), code),
    el('div', { className: 'field' }, el('label', { htmlFor: 'password' }, 'Password'), password, first && el('p', { className: 'hint' }, 'At least 10 characters.')),
    error, button));
  (first ? code : password).focus();
}

// Settings

let timer;
let changes = {};

function show(state) {
  clearInterval(timer);
  changes = {};
  const status = el('div', { className: 'card' }, el('p', { className: 'quiet' }, 'Checking…'));
  const saveText = el('p', { role: 'status' }, 'You have changes that are not saved.');
  const saveButton = el('button', { className: 'main', onclick: save }, 'Save');
  const bar = el('div', { className: 'save', hidden: true }, el('div', { className: 'row' }, saveText, saveButton));
  const controls = new Map();

  const changed = (name, value) => {
    changes[name] = value;
    saveText.className = '';
    saveText.textContent = 'You have changes that are not saved.';
    bar.hidden = false;
    refresh();
  };

  async function save() {
    saveButton.disabled = true;
    saveText.className = '';
    saveText.textContent = 'Saving. The bot starts again…';
    const answer = await call('/api/save', { values: changes });
    saveButton.disabled = false;
    if (answer.left) return;
    if (answer.saved) return show(answer.state);
    saveText.className = 'bad';
    saveText.textContent = answer.error ?? `Not saved, so the bot keeps running as before. ${answer.problems.join('. ')}.`;
  }

  function field(f) {
    const id = `f-${f.name}`;
    const { placeholder = '' } = f;
    const control = f.options
      ? el('select', { id, disabled: f.fixed, onchange: () => changed(f.name, control.value) }, ...f.options.map(([value, label]) => el('option', { value }, label)))
      : input(id, { type: f.secret ? 'password' : 'text', disabled: f.fixed, value: f.value, placeholder: f.secret && f.isSet ? 'Saved. Type to replace it.' : placeholder, oninput: () => changed(f.name, control.value), ...(f.secret ? { autocomplete: 'new-password' } : {}) });
    if (f.options) control.value = f.value || f.options[0][0];
    const remove = f.secret && f.isSet && !f.fixed && el('button', {
      type: 'button', className: 'link', 'aria-label': `Remove ${f.label}`,
      onclick: () => { control.value = ''; control.placeholder = 'Will be removed when you save.'; remove.hidden = true; changed(f.name, null); },
    }, 'Remove');
    const hint = f.fixed ? 'Set in .env or Portainer. Change it there.' : f.hint;
    if (hint) control.setAttribute('aria-describedby', `${id}-hint`);
    const box = el('div', { className: 'field' }, el('label', { htmlFor: id }, f.label), control, hint && el('p', { className: 'hint', id: `${id}-hint` }, hint), remove);
    controls.set(f.name, { f, box, control });
    return box;
  }

  function group(g) {
    const isUsed = g.id === 'whatsapp' ? !!g.fields[0].value : g.id === 'language' || g.fields.some((f) => f.secret && f.isSet);
    const result = el('p', { role: 'status' });
    const test = el('button', {
      type: 'button',
      onclick: async () => {
        test.disabled = true;
        result.className = 'quiet';
        result.textContent = 'Testing…';
        const r = await call('/api/test', { group: g.id, values: changes });
        test.disabled = false;
        const waiting = r.qr || r.expired;
        result.className = r.ok || waiting ? 'good' : 'bad';
        result.textContent = waiting ? 'WAHA answers. Save, then link the phone under Status.' : r.error ?? r.text;
        if (r.link) result.append(' ', outside(r.link));
      },
    }, 'Test');
    const language = g.id === 'language' && g.fields[0];
    const state = language ? (language.options.find(([code]) => code === language.value) ?? language.options[0])[1] : isUsed ? 'Filled in' : 'Not used';
    return el('details', { open: !isUsed && ['radarr', 'sonarr', 'telegram'].includes(g.id) },
      el('summary', {}, el('span', {}, g.title), el('span', { className: 'quiet' }, state)),
      el('div', { className: 'body' },
        el('p', { className: 'quiet' }, g.help, ' ', g.link && outside(g.link)),
        ...g.fields.map(field),
        g.canTest && el('div', { className: 'row' }, test, result)));
  }

  /** Some fields only matter for one way to connect. */
  function refresh() {
    for (const { f, box } of controls.values()) if (f.when) box.hidden = controls.get(f.when[0]).control.value !== f.when[1];
  }

  main.replaceChildren(
    el('header', {}, el('h1', {}, 'PocketArr'), el('button', { type: 'button', onclick: async () => { await call('/api/leave', {}); await open(); } }, 'Sign out')),
    el('h2', {}, 'Status'),
    status,
    ...SECTIONS.flatMap(([id, title]) => [el('h2', {}, title), ...state.groups.filter((g) => g.section === id).map(group)]),
    bar);
  refresh();

  let last = '';
  const look = async () => {
    if (document.hidden) return;
    const now = await call('/api/status');
    if (now.left || !status.isConnected) return;
    // Redraw only what changed, so a button does not lose the focus. A QR code changes by itself.
    const text = JSON.stringify(now);
    if (text === last && !text.includes('"qr":true')) return;
    last = text;
    drawStatus(status, state, now, look);
  };
  void look();
  timer = setInterval(look, 15_000);
}

function drawStatus(box, state, now, look) {
  if (now.error) return box.replaceChildren(el('p', { className: 'bad' }, now.error));
  const summary = now.running
    ? el('p', {}, 'The bot is running.')
    : el('p', {}, `The bot starts when these are done: ${state.problems.join('. ')}.`);
  const services = now.services.map((s) => {
    const answer = el('span', { className: s.ok ? 'good' : s.qr ? '' : 'bad' }, s.qr ? s.text : `${s.ok ? '✓' : '✗'} ${s.text}`, ...(s.link ? [' ', outside(s.link)] : []));
    if (s.qr) answer.append(el('img', { className: 'qr', alt: 'QR code to scan with WhatsApp', src: `/api/qr?${Date.now()}` }));
    if (s.expired) {
      const button = el('button', {
        type: 'button',
        onclick: async () => {
          button.disabled = true;
          button.textContent = 'Getting a code…';
          const { error } = await call('/api/new-qr', {});
          if (error) { button.disabled = false; button.textContent = `${error} Try again`; }
          else setTimeout(look, 4000);
        },
      }, 'Get a new QR code');
      answer.append(el('div', {}, button));
    }
    return el('li', {}, el('strong', {}, s.title), answer);
  });
  box.replaceChildren(summary,
    services.length ? el('ul', { className: 'services' }, ...services) : '',
    now.adminCode ? el('p', { className: 'note' }, 'Last step: send this code to your bot to become its admin. ', el('code', {}, now.adminCode)) : '');
}

async function open() {
  const state = await call('/api/state');
  if (state.enter) showEnter(state.enter);
  else if (state.error) main.replaceChildren(el('p', { className: 'bad' }, state.error));
  else show(state);
}
void open();
