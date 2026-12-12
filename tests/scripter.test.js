import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioDNA, compileTrackSpec, countLyrics, enforceStyle, planScenes, structureLyrics, timedLyrics, toDispatch } from '../frontend/scripter.js';

const input = { project_id: 'test_01', title: 'Nachts', prompt: 'Dunkler Drill auf Berlinerisch, tiefe Stimme, 150 BPM' };

test('normalization is idempotent, recognizes repeated hooks and preserves explicit sections', () => {
  const raw = 'Auf dem Heimweg\r\n\r\nKein Licht\r\n\r\nUm die Ecke\r\n\r\nKein Licht';
  const lyrics = structureLyrics(raw);
  assert.equal((lyrics.match(/\[Hook\]/g) || []).length, 2);
  assert.equal(lyrics.split('Kein Licht').length, 3);
  assert.match(lyrics, /^\[Intro\][\s\S]*\[Verse 1\][\s\S]*\[Hook\][\s\S]*\[Outro\]$/);
  assert.equal(structureLyrics(lyrics), lyrics);
  assert.equal(countLyrics(lyrics).lines, 4);
  assert.equal(structureLyrics('[Intro]\n\n[Verse 1]\nTest\n\n[Chorus]\nLicht\n\n[Outro]\nEnde'),
    '[Intro]\n\n[Verse 1]\nTest\n\n[Chorus]\nLicht\n\n[Outro]\nEnde');
});

test('track v1 is deterministic; style and tempo are enforced before dispatch', () => {
  const spec = compileTrackSpec(input);
  assert.deepEqual(compileTrackSpec(input), spec);
  assert.equal(spec.version, 1);
  assert.equal(spec.bpm, 150);
  assert.equal(spec.genre, 'Drill');
  assert.equal(spec.style_prompt_en.match(/\[.*?\]/g).length, 5);
  assert.equal(spec.persona, 'deep chest voice, Berlin dialect');
  const cleaned = enforceStyle('[Rap] [Pop-Ballad] [Bright Acoustic] [heavy autotune] [120 BPM]', 150);
  assert.match(cleaned, /150 BPM/);
  assert.doesNotMatch(cleaned, /ballad|bright|autotune/i);
  const payload = toDispatch(spec, 'ace_step_1_5', []);
  assert.equal(payload.engine, 'ace_step_1_5');
  assert.equal(payload.project_id, input.project_id);
  assert(!('version' in payload));
  assert.throws(() => compileTrackSpec({ ...input, project_id: '../../ab' }));
  assert.throws(() => compileTrackSpec({ ...input, prompt: 'Drill 221 bpm' }));
});

test('a follow-up inherits the persona, BPM and previous outro unless opted out', () => {
  const previous = audioDNA(compileTrackSpec({ ...input, lyrics: '[Verse]\nTest\n[Outro]\nEnde der Nacht' }));
  const child = compileTrackSpec({ ...input, prompt: 'gleiche Stimme, dunkler', previous });
  assert.equal(child.persona, previous.persona);
  assert.equal(child.bpm, 150);
  assert.match(child.structured_lyrics, /^\[Intro\]\nEnde der Nacht/);
  const fresh = compileTrackSpec({ ...input, prompt: 'Stilbruch: House, 124 BPM', previous });
  assert.equal(fresh.bpm, 124);
  assert.notEqual(fresh.persona, previous.persona);
  assert.doesNotMatch(fresh.structured_lyrics, /Ende der Nacht/);
});

test('the storyboard is beat-aligned and never marks dance as lip-sync', () => {
  const plan = planScenes(120, 17.25, 'Gesang und Tanz');
  assert.deepEqual(plan.map(s => s.time_start), [0, 8, 16]);
  assert.equal(plan.at(-1).time_end, 17.25);
  assert.ok(plan.every(s => s.is_lip_sync === (s.motion_type === 'lip_sync_performance')));
});

test('only explicit LRC timecodes become timed lines, including repeats', () => {
  assert.deepEqual(timedLyrics(structureLyrics('Vers ohne Zeitstempel')), []);
  const lrc = structureLyrics('[00:04.12][01:01.21]Refrain\n[00:07]Weiter');
  assert.deepEqual(timedLyrics(lrc), [{ time: 4.12, text: 'Refrain' }, { time: 7, text: 'Weiter' }, { time: 61.21, text: 'Refrain' }]);
});

test('the scripter infers a bridge and hooks in a continuous lyric without inventing words', () => {
  const raw = 'Weg zum Bahnhof\nLeer ist der Bahnsteig\nWo bist du\nDie Türen schließen\nWo bist du';
  const result = structureLyrics(raw);
  assert.equal(countLyrics(result).lines, 5);
  assert.match(result, /\[Hook\]\nWo bist du\n\n\[Bridge\]\nDie Türen schließen\n\n\[Hook\]\nWo bist du/);
  assert.equal(structureLyrics(result), result);
});

test('relative follow-ups use the BPM window, explicit tempo and style breaks take precedence', () => {
  const previous = audioDNA(compileTrackSpec(input));
  const turn = prompt => compileTrackSpec({ ...input, prompt, previous });
  assert.equal(turn('etwas schneller').bpm, 154);
  assert.equal(turn('langsamer').bpm, 146);
  assert.equal(turn('10 BPM schneller').bpm, 160);
  assert.equal(turn('schneller, 168 BPM').bpm, 168);
  assert.equal(turn('Stilbruch: schneller, House').bpm, 124);
  assert.doesNotMatch(enforceStyle('Vocal [Pop_Ballad] [Heavy Auto-Tune] [Bright Acoustic]', 150, 'Drill'), /ballad|bright|tune|\[\]/i);
});
