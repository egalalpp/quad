// Список открывается поверх прокручиваемой области. Фокус остаётся на кнопке.
const quadChoice = (() => {
  const icons = {
    down: 'M4 6.5 8 10.5 12 6.5',
    check: 'm3 8 3.2 3.2L13 4.5',
    right: 'm6 3.5 4.5 4.5L6 12.5',
    back: 'M13.5 8h-11M7 3.5 2.5 8 7 12.5',
    note: 'M6 11V4l7-1.6v7M6 11.4a2.1 1.7 0 1 1-4.2 0 2.1 1.7 0 1 1 4.2 0Zm7-1.6a2.1 1.7 0 1 1-4.2 0 2.1 1.7 0 1 1 4.2 0Z',
    sort: 'M2.5 4h11m-11 4H10m-7.5 4H7',
    search: 'M11.5 6.7a4.8 4.8 0 1 1-9.6 0 4.8 4.8 0 1 1 9.6 0ZM10.2 10.2l3.8 3.8',
  };
  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[id]);
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.append(path);
    return svg;
  }

  const logos = new Map(Array.from(document.querySelectorAll('.service[data-provider]'),
    (button) => [button.dataset.provider, button.querySelector('svg')]));
  function logo(provider) {
    const original = logos.get(provider);
    if (!original) return icon('note');
    const svg = original.cloneNode(true);
    svg.classList.add('service-mark');
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  }

  const menu = document.createElement('div');
  menu.className = 'choice-list';
  menu.id = 'quad-choice-list';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  document.body.append(menu);
  let current = null;
  let index = 0;
  let prefix = '';
  let typed = 0;

  function close() {
    if (!current) return;
    current.setAttribute('aria-expanded', 'false');
    current.removeAttribute('aria-activedescendant');
    current.removeAttribute('aria-controls');
    current = null;
    prefix = '';
    menu.hidden = true;
    menu.replaceChildren();
  }

  function point(next, scroll = true) {
    const rows = menu.children;
    rows[index]?.classList.remove('is-pointed');
    index = (next + rows.length) % rows.length;
    const row = rows[index];
    row.classList.add('is-pointed');
    current.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }

  function choose() {
    const control = current;
    const value = menu.children[index].dataset.value;
    close();
    if (control.value === value) return;
    control.value = value;
    control.paintChoice();
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function open(control) {
    close();
    if (!control.choices.length) return;
    current = control;
    control.focus({ preventScroll: true });
    control.setAttribute('aria-expanded', 'true');
    control.setAttribute('aria-controls', menu.id);
    menu.setAttribute('aria-label', control.choiceLabel);
    for (const [i, [value, text]] of control.choices.entries()) {
      const row = document.createElement('div');
      row.className = 'choice-item';
      row.id = 'quad-option-' + i;
      row.dataset.value = value;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(value === control.value));
      if (control.logos && logos.has(value)) row.append(logo(value));
      const label = document.createElement('span');
      label.textContent = text;
      row.append(label, icon('check'));
      row.onpointermove = () => { if (index !== i) point(i, false); };
      row.onclick = () => { point(i, false); choose(); };
      menu.append(row);
    }
    const box = control.getBoundingClientRect();
    const below = innerHeight - box.bottom - 14;
    const above = box.top - 14;
    const up = below < Math.min(310, 12 + 34 * control.choices.length) && above > below;
    menu.style.minWidth = Math.max(148, box.width) + 'px';
    menu.style.maxHeight = Math.min(310, Math.max(56, up ? above : below)) + 'px';
    menu.hidden = false;
    const x = box.left + box.width / 2 > innerWidth * .6 ? box.right - menu.offsetWidth : box.left;
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, x)) + 'px';
    menu.style.top = (up ? box.top - menu.offsetHeight - 6 : box.bottom + 6) + 'px';
    menu.style.transformOrigin = up ? 'bottom' : 'top';
    point(Math.max(0, control.choices.findIndex(([value]) => value === control.value)));
  }

  function keydown(event) {
    const control = event.currentTarget;
    const key = event.key;
    if (event.ctrlKey || event.metaKey || event.altKey || key === 'Tab') {
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key) && key.length !== 1) return;
    if (key === 'Escape' && !current) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') return close();
    if (current !== control) {
      open(control);
      if (!current || ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(key)) return;
    }
    if (key === 'Enter' || key === ' ') return choose();
    if (key === 'ArrowDown' || key === 'ArrowUp') return point(index + (key === 'ArrowDown' ? 1 : -1));
    if (key === 'Home' || key === 'End') return point(key === 'Home' ? 0 : -1);
    const now = performance.now();
    prefix = (now - typed < 650 ? prefix : '') + key.toLowerCase();
    typed = now;
    const hit = control.choices.findIndex(([, name]) => name.toLowerCase().startsWith(prefix));
    if (hit !== -1) point(hit);
  }

  function make(label, choices, selected, { button = document.createElement('button'), services = false, glyph } = {}) {
    button.classList.add('choice');
    button.type = 'button';
    button.choiceLabel = label;
    button.logos = services;
    button.setAttribute('role', 'combobox');
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.paintChoice = () => {
      const span = document.createElement('span');
      const name = button.choices.find(([id]) => id === button.value)?.[1] || label;
      span.textContent = name;
      button.setAttribute('aria-label', label + ' · ' + name);
      button.replaceChildren(span, icon('down'));
      if (services && logos.has(button.value)) button.prepend(logo(button.value));
      else if (glyph) button.prepend(icon(glyph));
    };
    button.setChoices = (options, value = button.value) => {
      if (button === current) close();
      button.choices = Object.entries(options);
      button.value = Object.hasOwn(options, value) ? value : button.choices[0]?.[0] ?? '';
      button.paintChoice();
    };
    button.setChoices(choices, selected);
    button.onclick = () => current === button ? close() : open(button);
    button.onkeydown = keydown;
    button.onblur = () => { if (current === button) close(); };
    return button;
  }

  menu.onmousedown = (event) => event.preventDefault();
  document.addEventListener('pointerdown', (event) => {
    if (current && !current.contains(event.target) && !menu.contains(event.target)) close();
  }, true);
  document.addEventListener('scroll', (event) => {
    if (current && event.target !== menu) close();
  }, true);
  document.addEventListener('quad:view', close);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  return { make, close, icon, logo };
})();
