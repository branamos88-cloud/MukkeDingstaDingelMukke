// APK entry point. No outgoing requests or server impersonation: the document,
// the audio worker, fonts, icons and all renderer modules live in the APK.
const files = globalThis.MukkeFiles;
const $ = id => document.getElementById(id);
const CHUNK = 192 * 1024;

function asBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function download(blob, name) {
  if (!files.begin(name, blob.size)) throw new Error('Export nicht verfügbar. Speicherplatz und offene Exporte prüfen.');
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK) {
      const chunk = await asBase64(blob.slice(offset, offset + CHUNK));
      if (!files.append(chunk)) throw new Error('Schreibfehler beim Export. Speicherplatz prüfen.');
    }
    if (!files.save()) throw new Error('Export unvollständig.');
  } catch (error) {
    files.cancel();
    throw error;
  }
}

function certificatePdf(data) {
  // A small, dependency-free A4 PDF using the standard Helvetica/WinAnsi font.
  // ASCII transliteration keeps its xref offsets and signature verifiable.
  const safe = text => String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const rows = [
    'MUKKE STUDIO  /  MASTER CLEARANCE', '',
    `ISRC DRAFT: ${data.isrc}`, 'ISO 3901 - local draft; no registration or rights verification.', '',
    `Project: ${data.project_id}`, `Title: ${data.title}`, `Rights holder: ${data.artist_name}`,
    `Created (UTC): ${data.issued}`, '', 'SHA-256 master fingerprint:', data.sha256,
  ].flatMap(row => {
    const result = [];
    while (row.length > 88) { let cut = row.lastIndexOf(' ', 88); if (cut < 24) cut = 88; result.push(row.slice(0, cut)); row = row.slice(cut).trimStart(); }
    result.push(row); return result;
  });
  const commands = ['BT', '/F1 16 Tf', '60 770 Td', `(${safe(rows.shift())}) Tj`, '/F1 10 Tf'];
  for (const row of rows) commands.push('0 -19 Td', `(${safe(row)}) Tj`);
  commands.push('ET');
  const content = commands.join('\n') + '\n';
  const bytes = value => new TextEncoder().encode(value);
  const stream = bytes(content);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${content}endstream`,
  ];
  const parts = [bytes('%PDF-1.4\n%Muk ke Studio\n')];
  const offsets = [0]; let offset = parts[0].length;
  for (const [index, object] of objects.entries()) {
    offsets.push(offset);
    const bytesObject = bytes(`${index + 1} 0 obj\n${object}\nendobj\n`);
    parts.push(bytesObject); offset += bytesObject.length;
  }
  const xref = offset;
  let tail = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const at of offsets.slice(1)) tail += `${String(at).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  parts.push(bytes(tail));
  return new Blob(parts, { type: 'application/pdf' });
}

// Match the gateway's draft algorithm; never transfer a master off the device.
async function certificate(fields, blob) {
  const now = new Date().toISOString();
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const code = String(new DataView(digest).getUint32(0) % 100000).padStart(5, '0');
  const isrc = `${fields.country_code}-${fields.registrant_code}-${now.slice(2, 4)}-${code}`.toUpperCase();
  const data = { ...fields, issued: now, sha256, isrc };
  return { isrc, sha256, save() {
    return download(certificatePdf(data), `Clearance - ${data.isrc}.pdf`);
  } };
}

// Injected by the build, not a runtime URL. A blob worker keeps synthesis and
// encoding off the UI thread even without Android's INTERNET permission.
globalThis.MukkeApp = Object.freeze({
  audioWorker: URL.createObjectURL(new Blob([__STUDIO_AUDIO_WORKER__], { type: 'text/javascript' })),
  lameModuleUrl: URL.createObjectURL(new Blob([files.lameModule()], { type: 'text/javascript' })),
  download, certificate,
});

const brand = document.querySelector('.wordmark');
brand.replaceChildren(brand.querySelector('img'), 'Mukke', brand.querySelector('span'));
brand.querySelector('span').textContent = 'Studio';
brand.setAttribute('aria-label', 'Mukke Studio');
$('gatewayStatus').textContent = 'Lokal auf diesem Gerät';
$('gatewayStatus').parentElement.title = 'Über diese App';
$('btnSyncAll').hidden = true;
$('syncSettings').closest('.inline').hidden = true;
$('apiBaseUrl').parentElement.hidden = true;
$('clearanceAudioPath').parentElement.hidden = true;
$('characterSelect').hidden = true;
document.querySelector('[data-open="tools"]').hidden = true;
$('engineSelect').replaceChildren(new Option('Lokaler Synth', 'synth'));
$('engineSelect').disabled = true;
$('engineSelect').parentElement.title = 'Lokaler Synth · offline';
$('engineSelect').parentElement.querySelector('[data-icon="chevron-down"]').remove();
$('settings').querySelector('h2').textContent = 'Mukke Studio · Android';
$('webgpuStatus').textContent = 'Diese Ausgabe arbeitet offline. Projekte und Aufnahmen liegen in der App. Vor der Deinstallation bitte exportieren.';
$('settings').querySelector('p:last-of-type').textContent = 'Kein Internet-, Mikrofon- oder pauschaler Speicherzugriff der App. Der lokale Synth, Mixer, Projekte und Audiodateien bleiben auf diesem Gerät. Für vollständig lokale Verarbeitung im Android-Dateidialog „Auf diesem Gerät“ wählen; ein Cloud-Dateianbieter kann seinen eigenen Dienst verwenden. Im Download-Ordner speichern. Vor einer Deinstallation WAV, ZIP und TrackSpec sichern. KI-Modelle und Stimmkonvertierung gibt es nur im separat selbst betriebenen Gateway-Studio. Die App bündelt LAME für MP3; LGPL- und Drittanbieter-Lizenzen hier unten.';
$('tabClearance').querySelector('.hint').textContent = 'SHA-256 des aktuellen WAV-Mixes. Der ISRC ist ein lokaler Entwurf, keine Registrierung oder Rechteprüfung.';

if (!globalThis.structuredClone || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
  document.body.textContent = 'Bitte Android System WebView aktualisieren und Mukke Studio erneut öffnen.';
} else {
  import('../frontend/dual-pane-app.js');
}
