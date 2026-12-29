import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { Sabnzbd } from '../src/library/sabnzbd.ts';
import { ArrLibrary } from '../src/library/arr.ts';
import { languages } from '../src/lang/index.ts';
import { probe } from '../src/page/probe.ts';
import { fakeSabnzbd, serve, world } from './fakes.ts';

describe('SABnzbd', () => {
  let sab: Awaited<ReturnType<typeof fakeSabnzbd>>;
  let w: Awaited<ReturnType<typeof world>>;
  const status = () => sab.state.slots.map((s) => s.status);

  beforeEach(async () => {
    sab = await fakeSabnzbd();
    w = await world({ engine: { sabnzbd: new Sabnzbd({ url: `${sab.url}/`, apiKey: 'sabkey' }) } });
  });
  afterEach(async () => { await w.close(); await sab.close(); });

  it('pauses, resumes and deletes one download, and nothing else', async () => {
    await w.admin.send('/queue');
    assert.deepEqual(w.admin.labels(), ['⏸ Pause', '🗑 Delete', '🔄 Refresh']);
    assert.match(await w.admin.press('Pause'), /💾 2 GB of 8 GB left\n⏸ Paused$/);
    assert.deepEqual(status(), ['Paused', 'Downloading']);
    assert.match(await w.admin.press('Resume'), /10 min left$/);
    assert.deepEqual(status(), ['Downloading', 'Downloading']);

    assert.match(await w.admin.press('Delete'), /Stop and delete the download of Dune\?/);
    assert.equal(sab.state.slots.length, 2);
    await w.admin.press('Back');
    await w.admin.press('Delete');
    // Radarr still lists it for a while, but the person shouldn't see it any more.
    assert.equal(await w.admin.press('Yes, delete it'), '🗑 The download of Dune was deleted.\n\nNothing is downloading.');
    assert.deepEqual(sab.state.slots.map((s) => s.nzo_id), ['SABnzbd_nzo_private']);
    assert.equal(await w.admin.send('/queue'), 'Nothing is downloading.');
  });

  it('shows the numbers of SABnzbd itself, to everyone', async () => {
    const dana = await w.join('Dana');
    Object.assign(sab.state.slots[0]!, { mb: '8192.00', mbleft: '4096.00', timeleft: '1:02:30:01' });
    for (const person of [w.admin, dana]) assert.match(await person.send('/queue'), /50%\n💾 4 GB of 8 GB left\n⏱ /);
    Object.assign(sab.state.slots[0]!, { mbleft: '1024.00', timeleft: '0:04:10' });
    for (const person of [w.admin, dana]) assert.match(await person.press('Refresh'), /88%\n💾 1 GB of 8 GB left\n⏱ 5 min left$/);
  });

  it('shows the speed of the download it is working on', async () => {
    Object.assign(sab.state.slots[0]!, { mb: '8192.00', mbleft: '1024.00', timeleft: '0:01:23' });
    Object.assign(sab.state.slots[1]!, { mb: '100.00', mbleft: '100.00', timeleft: '0:02:00' });
    sab.state.kbpersec = '12697.60';
    assert.match(await w.admin.send('/queue'), /⏱ 2 min left · 12\.4 MB\/s$/);
    sab.state.kbpersec = '512.00';
    assert.match(await w.admin.press('Refresh'), / · 512 kB\/s$/);
    // Nothing comes in.
    sab.state.kbpersec = '0.00';
    assert.match(await w.admin.press('Refresh'), /⏱ 2 min left$/);

    // SABnzbd is busy with another one, and calls both "Downloading".
    sab.state.kbpersec = '12697.60';
    sab.state.slots.reverse();
    assert.match(await w.admin.press('Refresh'), /⏱ 2 min left$/);
    sab.state.slots[0]!.status = 'Paused';
    assert.match(await w.admin.press('Refresh'), /12\.4 MB\/s$/);
    assert.match(await w.admin.press('Pause'), /⏸ Paused$/);
  });

  it('is only for admins and moderators', async () => {
    const dana = await w.join('Dana');
    assert.match(await dana.send('/queue'), /Dune/);
    assert.deepEqual(dana.labels(), ['🔄 Refresh']);
    for (const verb of ['open', 'pause', 'resume', 'del', 'dely']) assert.equal(await dana.act(`dl:${verb}:SABnzbd_nzo_dune`), languages.en!.notAllowed);
    assert.equal(await dana.act('dl:all'), languages.en!.notAllowed);
    assert.deepEqual(status(), ['Downloading', 'Downloading']);
    const mod = await w.join('Moe', 'mod');
    await mod.send('/queue');
    await mod.press('Pause');
    assert.deepEqual(status(), ['Paused', 'Downloading']);
  });

  it('leaves downloads alone that Radarr and Sonarr did not ask for', async () => {
    for (const verb of ['pause', 'dely']) assert.match(await w.admin.act(`dl:${verb}:SABnzbd_nzo_private`), /already finished or gone/);
    await w.admin.act('dl:dely');
    assert.deepEqual(status(), ['Downloading', 'Downloading']);
  });

  it('says when all of SABnzbd is paused, and can resume it', async () => {
    sab.state.paused = true;
    assert.match(await w.admin.send('/queue'), /^⏸ SABnzbd is paused\./);
    assert.doesNotMatch(await w.admin.press('Resume SABnzbd'), /is paused/);
    assert.equal(sab.state.paused, false);
  });

  it('still shows the downloads when SABnzbd does not answer', async () => {
    await w.admin.send('/queue');
    sab.state.down = true;
    assert.match(await w.admin.press('Pause'), /isn't answering/);
    assert.match(await w.admin.send('/queue'), /isn't answering[\s\S]*Dune/);
    assert.deepEqual(w.admin.labels(), ['🔄 Refresh']);
  });

  it('opens one download first when there are several', async () => {
    const record = (id: string, title: string, seasonNumber: number) => ({ downloadId: id, size: 100, sizeleft: 50, series: { title }, seasonNumber });
    const sonarr = await serve(() => ({ records: [record('a', 'Severance', 1), record('b', 'Severance', 1), record('c', 'Dark', 2), record('TORRENT', 'Lost', 1)] }));
    sab.state.slots = ['a', 'b', 'c'].map((nzo_id) => ({ nzo_id, status: 'Downloading' }));
    const own = await world({ library: new ArrLibrary(undefined, { url: sonarr.url, apiKey: 'k' }), engine: { sabnzbd: new Sabnzbd({ url: sab.url, apiKey: 'sabkey' }) } });
    try {
      await own.admin.send('/queue');
      assert.deepEqual(own.admin.labels(), ['📺 Severance · Season 1', '📺 Dark · Season 2', '🔄 Refresh']);
      await own.admin.press('Severance');
      assert.deepEqual(own.admin.labels(), ['⏸ Pause', '🗑 Delete', '↩ Back']);
      assert.match(await own.admin.press('Pause'), /Severance · Season 1[\s\S]*⏸ Paused$/);
      assert.deepEqual(status(), ['Paused', 'Paused', 'Downloading']);
      await own.admin.press('Back');
      assert.equal(own.admin.labels()[0], '⏸ Severance · Season 1');
    } finally { await own.close(); await sonarr.close(); }
  });

  it('explains on the setup page what is wrong', async () => {
    const test = (SABNZBD_API_KEY: string) => probe('sabnzbd', { SABNZBD_URL: sab.url, SABNZBD_API_KEY });
    assert.deepEqual(await test('sabkey'), { ok: true, text: 'Connected to SABnzbd 4.5.5.' });
    assert.match((await test('nzb')).text, /key is wrong/);
    sab.state.hostname = false;
    assert.match((await test('sabkey')).text, /doesn't accept this name/);
    assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: 'x', RADARR_URL: 'http://r', RADARR_API_KEY: 'k', SABNZBD_URL: 'http://s' }), /SABNZBD_API_KEY is missing/);
  });

  it('keeps the key out of addresses', async () => {
    await w.admin.send('/queue');
    assert.equal(sab.calls.length, 1);
    assert.ok(sab.calls.every((c) => !c.query.has('apikey')));
  });
});
