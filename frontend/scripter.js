// TrackSpec v1: this module has no network, clock, DOM or model dependencies.
export const keys = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
export const tags = ['Intro', 'Verse 1', 'Pre-Chorus', 'Chorus', 'Hook', 'Bridge', 'Outro'];
const known = /^\[(intro|verse(?:\s+\d+)?|pre-chorus|hook|chorus|bridge|outro)\]$/i;
const clean = text => String(text ?? '').normalize('NFC').replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();

export function countLyrics(text) {
  const lines = clean(text).split('\n').map(l => l.trim()).filter(l => l && !known.test(l));
  // Vowel nuclei are a language-dependent estimate, not word timing.
  return { lines: lines.length, syllables: (lines.join(' ').match(/[aeiouyäöüà-åè-ïò-öù-ü]+/gi) || []).length };
}

// Only user-supplied LRC timecodes may drive the playback text.
export function timedLyrics(raw) {
  const entries = [];
  for (const line of clean(raw).split('\n')) {
    const stamps = /\[(\d{1,3}):([0-5]\d(?:\.\d{1,3})?)\]/g;
    const text = line.replace(stamps, '').trim();
    for (const match of line.matchAll(stamps)) {
      entries.push({ time: Number(match[1]) * 60 + Number(match[2]), text });
    }
  }
  return entries.sort((a, b) => a.time - b.time);
}

function repetitions(phrases) {
  const seen = new Set(), repeated = new Set();
  for (const phrase of phrases) {
    if (phrase && seen.has(phrase)) repeated.add(phrase);
    seen.add(phrase);
  }
  return repeated;
}

export function structureLyrics(raw) {
  const text = clean(raw).replace(/(\[(?:intro|verse(?:\s+\d+)?|pre-chorus|bridge|hook|chorus|outro)\])\s*(?=\S)/gi, '$1\n');
  const blocks = [];
  let current;
  let nextSection = true;
  const lines = text.split('\n').map(s => s.trim());
  const manual = lines.some(line => known.test(line));
  // For continuous text split at the boundaries of repeated phrases. Explicit
  // headings or blank-line groupings always win over inferred line breaks.
  const repeatedLines = !manual && !lines.includes('') ? repetitions(lines.map(l => l.toLowerCase())) : null;
  let previousRepeated = false;
  for (const line of lines) {
    if (repeatedLines) {
      const isRepeated = repeatedLines.has(line.toLowerCase());
      if (isRepeated !== previousRepeated) nextSection = true;
      previousRepeated = isRepeated;
    }
    if (!line) { nextSection = true; continue; }
    if (known.test(line)) {
      const tag = line.slice(1, -1).toLowerCase().replace(/(^|-)([a-z])/g, (_, p, l) => p + l.toUpperCase());
      current = { tag, lines: [] };
      blocks.push(current);
      nextSection = false;
    } else {
      if (!current || (nextSection && !current.tag)) {
        current = { tag: '', lines: [] };
        blocks.push(current);
      }
      current.lines.push(line);
      nextSection = false;
    }
  }
  let verse = 0;
  const phrases = blocks.map(b => b.lines.join('\n').toLowerCase());
  const hasIntro = blocks.some(b => b.tag === 'Intro');
  const repeated = repetitions(phrases);
  const lastHook = phrases.findLastIndex(phrase => repeated.has(phrase));
  let hasHook = false;
  const hasOutro = blocks.some(b => b.tag === 'Outro');
  for (const [i, block] of blocks.entries()) {
    if (!block.tag) {
      if (repeated.has(phrases[i])) block.tag = 'Hook';
      else if (!i && blocks.length >= 4 && !hasIntro && !repeated.has(phrases[1])) block.tag = 'Intro';
      else if (!manual && verse && hasHook && i === lastHook - 1) block.tag = 'Bridge';
      else if (i === blocks.length - 1 && i >= 2 && !hasOutro) block.tag = 'Outro';
      else block.tag = `Verse ${verse + 1}`;
    }
    if (block.tag.startsWith('Verse')) verse++;
    if (['Hook', 'Chorus'].includes(block.tag)) hasHook = true;
  }
  if (blocks[0]?.tag !== 'Intro') blocks.unshift({ tag: 'Intro', lines: [] });
  if (blocks.at(-1)?.tag !== 'Outro') blocks.push({ tag: 'Outro', lines: [] });
  if (!verse) blocks.splice(1, 0, { tag: 'Verse 1', lines: [] });
  const firstVerse = blocks.findIndex(b => b.tag.startsWith('Verse'));
  if (!blocks.some((b, i) => i > firstVerse && ['Hook', 'Chorus'].includes(b.tag))) {
    blocks.splice(blocks.length - 1, 0, { tag: 'Hook', lines: [] });
  }
  if (text && !manual && !blocks.some(b => b.tag === 'Bridge')) {
    blocks.splice(blocks.length - 1, 0, { tag: 'Bridge', lines: [] });
  }
  return blocks.map(({ tag, lines }) => [`[${tag}]`, ...lines].join('\n')).join('\n\n');
}

const profiles = [
  [/\b(drill|trap|cypher|(?:deutsch)?rap|hip[ -]?hop)\b/i, 'Drill', 'Drill / hip hop', '808 bass, tight hats, dry kick, sparse keys', 144],
  [/\b(house|techno|disco|edm|dance)\b/i, 'House', 'Deep house', 'round bass, four-on-the-floor kick, piano, plucks', 124],
  [/\b(lo[ -]?fi|chill|jazz|boom[ -]?bap)\b/i, 'Lo-Fi', 'Lo-fi beats', 'muted bass, swung hats, soft electric piano, guitar', 84],
  [/\b(ambient|ruhig|cinematic|film)\b/i, 'Ambient', 'Cinematic ambient', 'soft sub, sparse drums, pads, piano', 80],
  [/\b(synth[ -]?wave|electro|synth|retro)\b/i, 'Synthwave', 'Synthwave', 'pulsing bass, gated drums, electric piano, analog pads', 120],
];
export const detectGenre = text => profiles.find(([pattern]) => pattern.test(text))?.[1];
export const detectBpm = text => Number(text.match(/(?:^|[^\d.])(-?\d+(?:\.\d+)?)\s*bpm\b/i)?.[1]);
export const breakSaga = text => /\b(stilbruch|neuer stil|ohne vererbung|reset style)\b/i.test(text);
const conflict = /pop[ _-]*ballad(?:e)?|heavy[ _-]*auto[ _-]*tune|bright[ _-]*acoustic/gi;
export function enforceStyle(style, bpm, genre) {
  const rap = genre === 'Drill' || profiles[0][0].test(style);
  const safe = rap ? style.replace(conflict, '').replace(/\[\s*\]/g, '') : style;
  return safe.replace(/\b\d+\s*bpm\b/gi, `${bpm} BPM`).replace(/\s+/g, ' ').trim().slice(0, 800);
}

function requestedTempo(instructions, parent, fallback) {
  // Explicit absolute tempo wins. Relative requests without a number stay in
  // the predecessor's window, not the genre's unrelated default range.
  const change = instructions.match(/(?:(\d+)\s*bpm\s+)?(schneller|langsamer|faster|slower)\b/i);
  const absolute = detectBpm(instructions);
  if (parent?.bpm && change && (change[1] || Number.isNaN(absolute))) {
    const up = /schneller|faster/i.test(change[2]);
    if (change[1]) return parent.bpm + (up ? 1 : -1) * Number(change[1]);
    return parent.bpm_window?.[up ? 1 : 0] ?? parent.bpm;
  }
  return Number.isNaN(absolute) ? (parent?.bpm ?? fallback) : absolute;
}

export function compileTrackSpec({ project_id, title, prompt = '', style = '', lyrics = '', bpm, key, previous, inheritIntro = false }) {
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(project_id)) throw new Error('Ungültige Projekt-ID.');
  const instructions = clean(`${prompt} ${style}`);
  const parent = breakSaga(instructions) ? null : previous;
  const genre = detectGenre(prompt) || detectGenre(style) || parent?.genre || 'Synthwave';
  const [, , name, defaultInstruments, defaultTempo] = profiles.find(p => p[1] === genre);
  const mentioned = [
    [/\b(?:piano|klavier|keys)\b/i, 'piano'], [/gitarr|guitar/i, 'guitar'],
    [/\b(?:808|subbass)\b/i, '808 bass'], [/\b(?:geige|violin|strings|streicher)/i, 'strings'],
    [/\b(?:kick|drums|schlagzeug)/i, 'drums'], [/\b(?:pads|synths?)\b/i, 'analog pads'],
  ].filter(([pattern]) => pattern.test(instructions)).map(([, instrument]) => instrument);
  const arrangement = parent?.genre === genre && parent.instruments ? parent.instruments : defaultInstruments;
  const instruments = Array.from(new Set([...mentioned, ...arrangement.split(', ')])).slice(0, 4).join(', ');
  const tempo = bpm ?? requestedTempo(instructions, parent, defaultTempo);
  if (!Number.isInteger(tempo) || tempo < 60 || tempo > 220) throw new Error('Bitte ein Tempo von 60 bis 220 BPM angeben.');
  const timbre = /\b(tief(?:e|er|ere|es|en|em)?|deep)\b/i.test(instructions) ? 'deep chest voice' :
    /\b(hell|high|sopran)\b/i.test(instructions) ? 'bright head voice' : parent?.persona || 'warm close vocal';
  const persona = /\b(Berlin|berliner(?:isch)?)\b/i.test(instructions) ? `${timbre.split(',')[0]}, Berlin dialect` : timbre;
  const mix = /dunk|dark/i.test(instructions) ? 'dark, low-passed highs, clear mids' :
    /hell|bright/i.test(instructions) && genre !== 'Drill' ? 'bright transients, open stereo image' :
      parent?.mix || 'warm, balanced stereo, clear mids';
  let structured = structureLyrics(lyrics);
  const override = inheritIntro || /outro.{0,40}intro/i.test(instructions);
  if (parent?.outro && (override || !/\[Intro\]\s*[^\s[]/i.test(structured))) {
    structured = structured.replace(/^\[Intro\][^[]*/i, () => `[Intro]\n${parent.outro}\n\n`);
  }
  if (structured.length > 32000) throw new Error('Songtext zu lang.');
  const stylePrompt = `[${name}] [${tempo} BPM, 4/4] [${persona}] [${instruments}] [${mix}]`;
  const tonality = key || keys.find(k => new RegExp(`\\b${k}[- ]?(?:moll|minor)\\b`, 'i').test(instructions)) || parent?.key || 'A';
  if (!keys.includes(tonality)) throw new Error('Ungültige Tonart.');
  const caption = clean(title || prompt.match(/[„"“]([^”"“]+)[”"“]/)?.[1] || prompt.split('\n')[0]).slice(0, 120);
  if (!caption) throw new Error('Ein Titel oder Prompt fehlt.');
  return { version: 1, project_id, title: caption, bpm: tempo, key: tonality, time_signature: '4/4', genre,
    style_prompt_en: enforceStyle(stylePrompt, tempo), structured_lyrics: structured, persona, mix, instruments };
}

export function audioDNA(spec) {
  const outro = spec.structured_lyrics.split(/\[outro\]/i)[1]?.trim().slice(-1500) || '';
  return { bpm: spec.bpm, bpm_window: [Math.max(60, spec.bpm - 4), Math.min(220, spec.bpm + 4)],
    key: spec.key, genre: spec.genre, instruments: spec.instruments, persona: spec.persona, mix: spec.mix, outro };
}

export function toDispatch(spec, engine, storyboard) {
  const { project_id, title, bpm, time_signature, structured_lyrics, style_prompt_en } = spec;
  return { project_id, title, bpm, time_signature, structured_lyrics, style_prompt_en, engine, six_stems: true, storyboard };
}

export function planScenes(bpm, duration, prompt, signature = '4/4') {
  const [beats, unit] = signature.split('/').map(Number);
  const bar = (60 / bpm) * beats * 4 / unit;
  const stride = bar * Math.max(4, Math.ceil(duration / bar / 32));
  const shots = ['Weite Totale', 'Langsame Kamerafahrt', 'Seitliche Bewegung', 'Nahaufnahme'];
  const scenes = [];
  for (let i = 0; i * stride < duration - 0.01; i++) {
    const dance = /tanz|dance|choreo/i.test(prompt);
    const voice = /gesang|vocal|lip.?sync/i.test(prompt) && i % 2 === 1;
    scenes.push({ scene_number: i + 1, time_start: +(i * stride).toFixed(3), time_end: +Math.min((i + 1) * stride, duration).toFixed(3),
      motion_type: voice ? 'lip_sync_performance' : dance ? 'dance_choreography' : 'b_roll_cinematic',
      is_lip_sync: voice, camera_motion: shots[i % shots.length], character_ids: [],
      visual_prompt: `${shots[i % shots.length]}: ${clean(prompt)}`.slice(0, 600) });
  }
  return scenes;
}
