import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Platform, View } from '../src/core/types.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { SeerrLibrary } from '../src/library/seerr.ts';
import { Person, serve, world } from './fakes.ts';

type World = Awaited<ReturnType<typeof world>>;

describe('requests', () => {
  let w: World;
  let sent: { to: string; view: View }[];
  let dana: Person;
  const listen = (platform: Platform) => w.engine.outbox.apps.set(platform, async (to, view) => { sent.push({ to: to.group ? to.chatId! : to.personId, view }); });
  const to = (name: string) => sent.filter((s) => s.to === name).map((s) => s.view.text);
  const settled = async () => { await new Promise((r) => setTimeout(r, 5)); await w.engine.outbox.flush(); };
  const check = async () => { await w.engine.requests.check(); await w.engine.outbox.flush(); };
  const ask = async (who: Person, title: string, kind = 'movie') => { await who.send(`/${kind} ${title}`); return who.press('Request'); };
  const answer = async (view: View, label: string, by = w.admin) => { by.view = view; return by.press(label); };

  beforeEach(async () => {
    w = await world();
    sent = [];
    listen('telegram');
    dana = await w.join('Dana');
    for (const id of [1, 2]) { w.store.setQuality(id, 'movie', { id: 1, name: 'HD-1080p' }); w.store.setQuality(id, 'series', { id: 5, name: 'WEB-1080p' }); }
  });
  afterEach(() => w.close());

  it('asks the admin, adds after a yes, and tells when it is ready, once', async () => {
    assert.match(await ask(dana, 'Dune'), /asked the admin/);
    assert.equal(w.radarr.state.movies.length, 0);
    await settled();
    assert.match(to('admin')[0]!, /Dana asks for Dune \(2021\)\nHD-1080p/);
    assert.match(await answer(sent[0]!.view, 'Approve'), /You approved/);
    await settled();
    assert.match(to('Dana')[0]!, /was approved/);
    await check();
    assert.equal(to('Dana').length, 1);
    w.radarr.state.movies[0].hasFile = true;
    await check();
    await check();
    assert.deepEqual(to('Dana').slice(1), ['🍿 Dune (2021) is ready to watch!']);
    assert.match(await dana.send('/requests'), /Dune \(2021\)\n✅ Ready/);
  });

  it('tells about a no, and the request does not count toward the limit', async () => {
    await w.admin.send('/settings');
    while (!w.admin.view!.text.includes('Movies: 1\n')) await w.admin.press('➖ Movies');
    await ask(dana, 'Dune');
    await settled();
    await answer(sent[0]!.view, 'Decline');
    await settled();
    assert.match(to('Dana')[0]!, /declined/);
    assert.match(await ask(dana, "Ocean's"), /asked the admin/);
    assert.match(await ask(dana, 'Dune'), /limit of 1 movies/);
    // Moderators have no limit and need no approval.
    assert.match(await ask(w.admin, 'Dune'), /was added/);
  });

  it('lets only one of two approvers through, and members never', async () => {
    const mia = await w.join('Mia', 'mod');
    await ask(dana, 'Dune');
    await settled();
    assert.equal(sent.length, 2);
    assert.match(await dana.act('r:1:ok'), /can't do that/);
    const press = (p: Person) => w.engine.handle({ ...p.from, action: 'r:1:ok' });
    const both = await Promise.all([press(w.admin), press(mia)]);
    assert.deepEqual(both.map((r) => /You approved/.test(r!.view!.text)).sort(), [false, true]);
    assert.equal(w.radarr.state.movies.length, 1);
  });

  it('keeps the request when Radarr is down during approval', async () => {
    await ask(dana, 'Dune');
    w.radarr.state.down = true;
    assert.match(await w.admin.act('r:1:ok'), /isn't answering/);
    w.radarr.state.down = false;
    await w.admin.send('/pending');
    await w.admin.press('Dune');
    assert.match(await w.admin.press('Approve'), /You approved/);
    assert.ok(w.admin.view!.photo && w.admin.view!.samePhoto, 'the poster stays');
  });

  it('does not ask twice for the same title and tells everyone', async () => {
    const bob = await w.join('Bob');
    w.store.setQuality(3, 'movie', { id: 1, name: 'HD-1080p' });
    await ask(dana, 'Dune');
    assert.match(await ask(bob, 'Dune'), /already asked for/);
    await w.admin.act('r:1:ok');
    w.radarr.state.movies[0].hasFile = true;
    await check();
    assert.equal(to('Dana').at(-1), to('Bob').at(-1));
    assert.match(to('Bob').at(-1)!, /ready to watch/);
  });

  it('can be cancelled by the person who asked, only while waiting', async () => {
    await ask(dana, 'Dune');
    await dana.send('/requests');
    const cancel = dana.actionOf('Cancel');
    assert.match(await w.admin.act(cancel), /can't do that/);
    assert.match(await dana.act(cancel), /Cancelled/);
    assert.match(await w.admin.act('r:1:ok'), /already handled/);
  });

  it('tells season by season', async () => {
    await w.admin.act('cfg:approval');
    await ask(dana, 'Severance', 'series');
    const [show] = w.sonarr.state.series;
    const files = (season: number, have: number, aired: number) => { show.seasons[season].statistics = { episodeFileCount: have, episodeCount: aired }; };
    files(1, 3, 9); files(2, 0, 10);
    await check();
    assert.equal(to('Dana').length, 0);
    files(1, 9, 9);
    await check();
    assert.match(to('Dana')[0]!, /ready to watch: Season 1\./);
    await check();
    assert.equal(to('Dana').length, 1);
    files(2, 10, 10);
    await check();
    assert.match(to('Dana')[1]!, /: Season 2\./);
    assert.match(await dana.send('/requests'), /✅ Ready/);
  });

  it('tells at once with Seerr, which itself notices only much later', async () => {
    const seerr = await serve(({ path }) => {
      if (path.endsWith('/movie/438631')) return { id: 438631, title: 'Dune', releaseDate: '2021-01-01', mediaInfo: { id: 1, status: 3 } };
      if (path.endsWith('/tv/371981')) return { id: 371981, name: 'Severance', externalIds: { tvdbId: 371980 }, seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }], mediaInfo: { id: 2, status: 3, seasons: [{ seasonNumber: 1, status: 3 }, { seasonNumber: 2, status: 3 }] } };
      return undefined;
    });
    const arr = new ArrLibrary({ url: w.radarr.url, apiKey: 'rkey' }, { url: w.sonarr.url, apiKey: 'skey' });
    const library = new SeerrLibrary({ url: seerr.url, apiKey: 'k' }, arr);
    try {
      assert.equal((await library.get('movie', 438631, 'en'))!.available, false);
      w.radarr.state.movies.push({ id: 1, tmdbId: 438631, title: 'Dune', monitored: true, hasFile: true });
      assert.equal((await library.get('movie', 438631, 'en'))!.available, true);
      const season = (seasonNumber: number, episodeFileCount: number) => ({ seasonNumber, monitored: true, statistics: { episodeFileCount, episodeCount: 9 } });
      w.sonarr.state.series.push({ id: 1, tvdbId: 371980, title: 'Severance', seasons: [season(1, 9), season(2, 3)] });
      const show = (await library.get('series', 371981, 'en'))!;
      assert.deepEqual([show.available, ...show.seasons.map((s) => s.available)], [false, true, false]);
      w.radarr.state.down = true;
      assert.equal((await library.get('movie', 438631, 'en'))!.available, false);
      w.radarr.state.down = false;

      // The whole way, for a request made through Seerr.
      const own = await world({ library });
      try {
        const got: string[] = [];
        own.engine.outbox.apps.set('telegram', async (_to, view) => { got.push(view.text); });
        const admin = own.store.users()[0]!;
        own.store.run(`INSERT INTO requests (user_id, kind, key, title, status, origin, created, decided) VALUES (?, 'movie', 438631, 'Dune (2021)', 'approved', '{"platform":"telegram","chatId":null}', ?, ?)`, admin.id, Date.now(), Date.now());
        await own.engine.requests.check();
        await own.engine.outbox.flush();
        assert.deepEqual(got, ['🍿 Dune (2021) is ready to watch!']);
      } finally { await own.close(); }
    } finally { await seerr.close(); }
  });

  it('takes a request again after the title was deleted in Radarr, also when Seerr has not noticed', async () => {
    let media: { id: number; status: number; serviceId?: number; externalServiceId?: number; updatedAt: string } | undefined;
    let servers = [{ id: 0, isDefault: true, is4k: false, activeDirectory: '/movies' }];
    const seerr = await serve(({ method, path }) => {
      const p = path.replace('/api/v1', '');
      if (p === '/movie/438631') return { id: 438631, title: 'Dune', releaseDate: '2021-01-01', mediaInfo: media };
      if (p === '/service/radarr') return servers;
      if (p === '/service/radarr/0') return { profiles: [{ id: 5, name: 'HD' }] };
      if (method === 'DELETE' && p === '/media/1') { media = undefined; return {}; }
      if (method === 'DELETE' && p === '/media/1/file') throw new Error('500');
      if (method === 'POST' && p === '/request') {
        if (media) throw new Error('409');
        media = { id: 1, status: 3, updatedAt: new Date().toISOString() };
        return {};
      }
      return undefined;
    });
    const arr = new ArrLibrary({ url: w.radarr.url, apiKey: 'rkey' });
    const library = new SeerrLibrary({ url: seerr.url, apiKey: 'k' }, arr);
    const wanted = async () => (await library.get('movie', 438631, 'en'))!.inLibrary;
    const add = () => library.add({ kind: 'movie', key: 438631, qualityId: 5, seasons: null });
    try {
      await add();
      assert.equal(await wanted(), true, 'Seerr is still sending it to Radarr');
      Object.assign(media!, { serviceId: 0, externalServiceId: 9 });
      w.radarr.state.movies.push({ id: 9, tmdbId: 438631, title: 'Dune', monitored: true, hasFile: false });
      assert.equal(await wanted(), true);
      w.radarr.state.movies = [];
      assert.equal(await wanted(), false, 'deleted in Radarr');

      w.radarr.state.down = true;
      assert.equal(await wanted(), true, 'Radarr cannot tell');
      w.radarr.state.down = false;
      servers = [...servers, { ...servers[0]!, id: 1, isDefault: false }];
      assert.equal(await wanted(), true, 'it may be on the other Radarr');
      servers = servers.slice(0, 1);

      await add();
      assert.equal(seerr.calls.filter((c) => c.method === 'DELETE').length, 1);
      assert.equal(await wanted(), true, 'asked for again');
      Object.assign(media!, { serviceId: 0, externalServiceId: 10 });
      await library.remove('movie', 438631);
      assert.equal(media, undefined);
    } finally { await seerr.close(); }
  });

  it('forgets a request at once when the title is removed', async () => {
    const status = () => w.store.all<{ status: string }>('SELECT status FROM requests ORDER BY id').map((r) => r.status);
    await ask(w.admin, 'Dune');
    await w.admin.send('/movie Dune');
    await w.admin.press('Remove');
    await w.admin.press('Yes');
    assert.deepEqual(status(), ['gone']);
    await ask(w.admin, 'Dune');
    assert.deepEqual(status(), ['gone', 'approved']);
    // Deleted in Radarr itself, and asked for again before we looked.
    w.radarr.state.movies = [];
    await ask(w.admin, 'Dune');
    assert.deepEqual(status(), ['gone', 'gone', 'approved']);
  });

  it('tells about a title that was already on its way', async () => {
    await ask(w.admin, 'Dune');
    w.store.run('DELETE FROM requests');
    await dana.send('/movie Dune');
    assert.match(await dana.press('Tell me'), /will tell you/);
    await dana.press('Tell me');
    w.radarr.state.movies[0].hasFile = true;
    await check();
    assert.equal(to('Dana').length, 1);
  });

  it('keeps waiting while Radarr is down, and stops when a title was removed', async () => {
    await ask(w.admin, 'Dune');
    w.store.run('UPDATE requests SET decided = 1');
    w.radarr.state.down = true;
    await check();
    assert.match(await w.admin.send('/requests'), /On its way/);
    w.radarr.state.down = false;
    w.radarr.state.movies = [];
    await check();
    assert.match(await w.admin.send('/requests'), /No longer on the server/);
  });

  it('retries a message that could not be sent, and falls back to the group', async () => {
    let fail = true;
    w.engine.outbox.apps.set('telegram', async (t, view) => {
      if (fail || !t.group) throw new Error('blocked');
      sent.push({ to: t.chatId!, view });
    });
    await w.admin.act('cfg:approval');
    await dana.send('/movie Dune', { isPrivate: false, chatId: 'family' });
    await dana.act(dana.actionOf('Request'), { isPrivate: false, chatId: 'family' });
    w.radarr.state.movies[0].hasFile = true;
    await check();
    assert.equal(sent.length, 0);
    assert.equal(w.store.all('SELECT * FROM outbox').length, 1);
    fail = false;
    w.store.run('UPDATE outbox SET next_try = 0');
    await w.engine.outbox.flush();
    assert.match(to('family')[0]!, /ready to watch/);
    assert.equal(w.store.all('SELECT * FROM outbox').length, 0);
  });

  it('forgets a removed person', async () => {
    await ask(dana, 'Dune');
    await w.admin.act('p:2:dely');
    assert.match(await w.admin.send('/pending'), /Nothing is waiting/);
  });
});
