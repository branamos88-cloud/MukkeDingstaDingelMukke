// Defined only by the network-free Android entry point, before loading the studio.
export const device = globalThis.MukkeApp;
export const $ = id => document.getElementById(id);
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
export function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', device ? `#mukke-icon-${name}` : `/vendor/icons.svg#${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.icon = name;
  svg.append(use);
  return svg;
}
export function button(name, text, action, className, hint) {
  const btn = el('button', className);
  btn.type = 'button';
  if (name) btn.append(icon(name));
  if (text) btn.append(text);
  if (hint) { btn.title = hint; btn.setAttribute('aria-label', hint); }
  btn.addEventListener('click', action);
  return btn;
}
export function clock(sec, precise = false) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}${precise ? `.${Math.floor(sec * 10) % 10}` : ''}`;
}
let dismiss;
export function notify(message, error = false) {
  const toast = $('toast');
  (document.querySelector('dialog[open]') || document.body).append(toast);
  toast.hidden = false;
  toast.classList.toggle('error', error);
  toast.textContent = message;
  clearTimeout(dismiss);
  dismiss = setTimeout(() => { toast.hidden = true; }, error ? 6200 : 3200);
}
export const report = error => notify(error?.message || String(error), true);
export async function busy(control, action) {
  if (control.disabled) return;
  control.disabled = true;
  control.setAttribute('aria-busy', 'true');
  try { return await action(); }
  catch (error) { report(error); }
  finally { control.removeAttribute('aria-busy'); control.disabled = false; }
}
export function onForm(id, callback) {
  $(id).onsubmit = e => {
    e.preventDefault();
    const trigger = e.submitter || $(id).querySelector('.primary');
    busy(trigger, callback);
  };
}
export function showDialog(id) {
  const popup = $(id);
  document.querySelector('dialog[open]')?.close();
  $('toast').hidden = true;
  popup.dispatchEvent(new Event('beforeopen'));
  popup.showModal();
}
export function view(id) {
  const target = $(id), pane = target.closest('.pane');
  for (const panel of pane.querySelectorAll('.tab-panel')) panel.classList.toggle('active', panel === target);
  for (const container of [pane.querySelector('.tabs'), document.querySelector('.mobile-nav')]) {
    for (const tab of container.querySelectorAll('button')) {
      tab.classList.toggle('active', tab.dataset.view === id);
      tab.setAttribute('aria-pressed', tab.dataset.view === id);
    }
  }
  for (const other of document.querySelectorAll('.pane')) other.classList.toggle('mobile-visible', other === pane);
  if (!$('storyboardVideo').getClientRects().length) $('storyboardVideo').pause();
  target.dispatchEvent(new Event('reveal'));
}
export function download(blob, name) {
  name = name.replace(/[/\\:*?"<>|\n]/g, '_');
  if (device) return device.download(blob, name);
  const anchor = el('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = name;
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
}
export function mediaLink(label, path) {
  if (!/^\/media\/[\w./-]+$/.test(path) || path.includes('..')) throw new Error('Ungültige Medien-URL.');
  const link = el('a', '', label);
  link.href = path; link.download = '';
  return link;
}
export function initUI() {
  document.querySelectorAll('i[data-icon]').forEach(node => node.replaceWith(icon(node.dataset.icon)));
  document.querySelectorAll('dialog').forEach(dlg => {
    dlg.append(button('x', '', () => dlg.close(), 'close icon-button', 'Schließen'));
    dlg.addEventListener('click', e => {
      const { left, right, top, bottom } = dlg.getBoundingClientRect();
      if (e.target === dlg && (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom)) dlg.close();
    });
  });
  for (const btn of document.querySelectorAll('[data-open]')) btn.onclick = () => showDialog(btn.dataset.open);
  for (const btn of document.querySelectorAll('[data-view]')) btn.onclick = () => view(btn.dataset.view);
  $('btnFocus').onclick = () => {
    const focus = $('studio').classList.toggle('focus');
    $('btnFocus').replaceChildren(icon(focus ? 'minimize' : 'maximize'));
    $('btnFocus').title = focus ? 'Chat einblenden' : 'Workbench vergrößern';
    $('btnFocus').setAttribute('aria-label', $('btnFocus').title);
  };
}
