// Runs inside your dev page. Look follows the Chrome DevTools inspect overlay.
(() => {
  const src = document.currentScript?.src || '';
  // Added by the extension's page address, not by a script tag in a project.
  const startOn = /[?&]auto=1\b/.test(src);
  // Gone before React hydrates, so it can't count as a mismatch.
  document.currentScript?.remove();
  if (window.__elementToClaude) return;
  window.__elementToClaude = true;

  const BASE_PORT = 5199;
  // The extension's page address names its window's port. BASE_PORT covers script tags in projects, and windows that moved port since.
  const OWN_PORT = Number(/[?&]port=(\d+)/.exec(src)?.[1]) || BASE_PORT;
  const api = (path, init) =>
    fetch(`http://127.0.0.1:${OWN_PORT}${path}`, init).catch((err) => (OWN_PORT === BASE_PORT ? Promise.reject(err) : fetch(`http://127.0.0.1:${BASE_PORT}${path}`, init)));
  const report = (message) => api('/log', { method: 'POST', body: message }).catch(() => {});


  const host = document.createElement('div');
  host.setAttribute('data-element-to-claude', '');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font: 12px/1.4 ui-monospace, Consolas, Menlo, monospace; }
      #box { position: fixed; display: none; background: rgba(111, 168, 220, .55); outline: 1px solid #1a73e8; }
      #label { position: fixed; display: none; max-width: min(420px, calc(100vw - 16px)); padding: 3px 7px; border-radius: 3px; background: #202124; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #toast { position: fixed; right: 12px; bottom: 60px; display: none; max-width: calc(100vw - 24px); padding: 6px 10px; border-radius: 3px; background: #202124; color: #fff; }
      #toast.error { background: #b3261e; }
      #toggle { position: fixed; right: 12px; bottom: 12px; height: 40px; padding: 0 12px; display: flex; align-items: center; gap: 8px; border: 1px solid #5f6368; border-radius: 4px; background: #202124; color: #e8eaed; cursor: pointer; pointer-events: auto; }
      #toggle:hover { background: #3c4043; }
      #toggle:focus-visible { outline: 2px solid #8ab4f8; outline-offset: 2px; }
      #toggle[aria-pressed="true"] { background: #1a73e8; border-color: #1a73e8; color: #fff; }
    </style>
    <div id="box"></div><div id="label"></div><div id="toast" role="status"></div>
    <button id="toggle" type="button" aria-pressed="false" title="Alt+Shift+X also works. Shift+click to pick several. Alt+click opens the code, Alt+Shift+click its CSS. ↑ or Alt+scroll picks the parent, ↓ goes back.">
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M2.5 10v3.5H6"/><path d="M8 8l6 2-2.5 1.5L10 14z" fill="currentColor"/></svg>
      <span id="toggle-text">Pick for Claude</span>
    </button>`;
  const $ = (id) => root.getElementById(id);
  const box = $('box');
  const label = $('label');
  const toast = $('toast');
  const toggle = $('toggle');

  const crosshair = new CSSStyleSheet();
  crosshair.replaceSync('* { cursor: crosshair !important; }');

  let picking = false;
  let current = null;
  let toastTimer;

  const isOurs = (e) => e.composedPath().includes(host);

  function describe(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    else if (typeof el.className === 'string' && el.className.trim()) s += `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`;
    return s;
  }

  function selectorFor(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n.id && document.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];
      const tag = n.tagName.toLowerCase();
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.join(' > ');
  }

  // ponytail: reads React's private fiber fields, so this gives nothing outside React and may need updating across majors.
  // Follows owners (who rendered this) rather than parents, which in Next are mostly its own router internals.
  // Server components are plain { name, owner } records, client ones are fibers.
  function reactInfo(el) {
    for (let n = el; n; n = n.parentElement) {
      const key = Object.keys(n).find((k) => k.startsWith('__reactFiber$'));
      const fiber = key && n[key];
      if (!fiber) continue;
      const components = [];
      for (let o = fiber._debugOwner; o && components.length < 8; o = o._debugOwner || o.owner) {
        const name = o.name || o.type?.displayName || o.type?.name;
        if (name && !components.includes(name)) components.push(name);
      }
      if (!components.length) continue;
      // Where each component around the element is used, nearest first: <Badge> in ProductCard, then <ProductCard> in App.
      // The root component is left out, since where it's mounted (createRoot) is never what anyone wants to change.
      // hasText: the component got the clicked text as a prop (tag="New"), so that text is written at its call site.
      const text = ownText(el);
      const owners = [];
      for (let o = fiber._debugOwner; o && owners.length < 3; o = o._debugOwner || o.owner) {
        if (!(o._debugOwner || o.owner)) break;
        const name = o.name || o.type?.displayName || o.type?.name;
        const stack = o._debugStack?.stack || o.debugStack?.stack;
        const props = o.memoizedProps || o.props || {};
        const hasText = !!text && Object.values(props).some((v) => (typeof v === 'string' || typeof v === 'number') && String(v).trim() === text);
        if (name && stack) owners.push({ name, stack, hasText });
      }
      const s = fiber._debugSource;
      // React 19 dropped _debugSource; _debugStack says where this element's JSX ran, which the extension maps back to the source line.
      return { components, source: s ? `${s.fileName}:${s.lineNumber}` : '', stack: fiber._debugStack?.stack || '', owners };
    }
    return { components: [], source: '', stack: '', owners: [] };
  }

  // Svelte dev builds put the template location on each element. Svelte 4 counts lines from 0 and also records `char`; Svelte 5 counts from 1.
  function svelteInfo(el) {
    for (let n = el; n; n = n.parentElement) {
      const loc = n.__svelte_meta?.loc;
      if (!loc?.file) continue;
      const name = loc.file.split(/[\\/]/).pop().replace(/\.svelte$/, '');
      return { components: [name], source: `${loc.file}:${loc.line + ('char' in loc ? 1 : 0)}:${loc.column + 1}`, stack: '' };
    }
    return null;
  }

  // Vue keeps the owning component on each element. In dev its type knows the .vue file, but not the line.
  function vueInfo(el) {
    for (let n = el; n; n = n.parentElement) {
      let c = n.__vueParentComponent;
      if (!c) continue;
      const file = c.type?.__file || '';
      const components = [];
      for (; c && components.length < 8; c = c.parent) {
        const name = c.type?.__name || c.type?.name;
        if (name && !components.includes(name)) components.push(name);
      }
      return { components, source: file, stack: '' };
    }
    return null;
  }

  function frameworkInfo(el) {
    const react = reactInfo(el);
    return react.components.length ? react : svelteInfo(el) || vueInfo(el) || react;
  }

  // Stylesheet rules that match this element: ones naming its own class or id first, then the latest in the page first.
  // Vite tags each dev stylesheet with its file; other sheets give their URL, which the extension maps through its source map.
  function cssRules(el) {
    const own = [...el.classList].map((c) => `.${CSS.escape(c)}`).concat(el.id ? [`#${CSS.escape(el.id)}`] : []);
    const direct = (selector) => selector.split(',').some((s) => s.trim().split(/[\s>+~]+/).pop().split(/(?=[.#:[])/).some((t) => own.includes(t)));
    const found = [];
    const walk = (rules, file) => {
      for (const rule of rules) {
        if (rule.selectorText) {
          let hit = false;
          try {
            hit = el.matches(rule.selectorText);
          } catch {
            // Selectors like ::before can't be matched against an element.
          }
          if (hit) found.push({ file, selector: rule.selectorText, direct: direct(rule.selectorText) });
        } else if (rule.cssRules && (!rule.media || matchMedia(rule.media.mediaText).matches)) {
          walk(rule.cssRules, file);
        }
      }
    };
    for (const sheet of document.styleSheets) {
      const file = sheet.ownerNode?.dataset?.viteDevId || sheet.href || '';
      if (!file) continue;
      try {
        walk(sheet.cssRules, file);
      } catch {
        // A stylesheet from another origin can't be read.
      }
    }
    return found
      .reverse()
      .sort((a, b) => b.direct - a.direct)
      .slice(0, 5)
      // shared: the rule doesn't name this element's own class or id, so it styles other elements too (input, select, button).
      .map(({ file, selector, direct }) => ({ file, selector, shared: !direct }));
  }

  // The text of an element with no child elements, short enough to be a literal in the source ("New", "Add to cart").
  function ownText(el) {
    const t = el.children.length ? '' : (el.textContent || '').trim();
    return t.length <= 120 ? t : '';
  }

  // Only what finds the element in the code. The text is used to find where it is written and is never sent to Claude.
  function snapshot(el) {
    return { url: location.href, selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: ownText(el), rules: cssRules(el), ...frameworkInfo(el) };
  }

  function say(message, isError) {
    toast.textContent = message;
    toast.className = isError ? 'error' : '';
    toast.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.style.display = 'none'), isError ? 6000 : 2500);
  }

  // mode is 'pick' (mention in Claude), 'open' (the JSX) or 'css' (the stylesheet rule).
  const WORDS = { pick: ['Mentioned in Claude', 'mention'], open: ['Opening the code for', 'open the code for'], css: ['Opening the CSS for', 'open the CSS for'] };
  async function send(el, mode) {
    const name = describe(el);
    const [done, verb] = WORDS[mode];
    if (mode !== 'pick') say(`${done} ${name}`);
    try {
      const { port } = await api('/target').then((r) => r.json());
      const res = await fetch(`http://127.0.0.1:${port}/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot(el)) });
      if (!res.ok) throw new Error((await res.json()).error || `HTTP ${res.status}`);
      if (mode === 'pick') say(`${done}: ${name}`);
      report(`${mode} ${name}`);
    } catch (err) {
      say(`Could not ${verb} ${name}: ${err.message}`, true);
      report(`${mode} failed ${name}: ${err.message}`);
    }
  }

  function highlight(el) {
    current = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const name = frameworkInfo(el).components[0];
    label.textContent = `${describe(el)}  ${Math.round(r.width)}×${Math.round(r.height)}${name ? `  <${name}>` : ''}`;
    label.style.display = 'block';
    const h = label.offsetHeight;
    label.style.left = `${Math.max(8, Math.min(r.left, innerWidth - label.offsetWidth - 8))}px`;
    label.style.top = `${r.top - h - 6 >= 0 ? r.top - h - 6 : Math.min(r.bottom + 6, innerHeight - h - 8)}px`;
  }

  function setPicking(on) {
    picking = on;
    toggle.setAttribute('aria-pressed', String(on));
    $('toggle-text').textContent = on ? 'Click, or Alt+click for code (Esc stops)' : 'Pick for Claude';
    // Not a style attribute on <html>: this can run before React hydrates, and it would count as a mismatch.
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== crosshair).concat(on ? [crosshair] : []);
    report(`picking ${on ? 'on' : 'off'}`);
    if (!on) {
      current = hovered = null;
      box.style.display = label.style.display = 'none';
    }
  }

  // Stop the app seeing presses while picking, so a picked link or button does nothing.
  const swallow = (e) => {
    if (!picking || isOurs(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'submit']) addEventListener(type, swallow, true);

  // `hovered` is the element under the mouse; `current` can be one of its ancestors after ↑ or Alt+scroll.
  let hovered = null;
  addEventListener('mousemove', (e) => {
    if (!picking || isOurs(e)) return;
    const el = e.target;
    // Only a new element under the mouse resets the level, so a small move keeps a chosen parent.
    if (el instanceof Element && el !== hovered) highlight((hovered = el));
  }, true);

  // up: one level out, stopping at <body>. down: one level back toward the hovered element.
  function climb(up) {
    if (!current || !hovered) return;
    if (up) {
      if (current.parentElement && current !== document.body) highlight(current.parentElement);
      return;
    }
    for (let n = hovered; n && n !== current; n = n.parentElement) {
      if (n.parentElement === current) return highlight(n);
    }
  }

  // A notch on a mouse wheel is one level; a trackpad sends many small events, so steps are spaced out.
  let lastClimb = 0;
  addEventListener('wheel', (e) => {
    if (!picking || !e.altKey || !current) return;
    e.preventDefault();
    if (e.timeStamp - lastClimb < 120) return;
    lastClimb = e.timeStamp;
    climb(e.deltaY < 0);
  }, { capture: true, passive: false });

  addEventListener('click', (e) => {
    if (!picking || isOurs(e)) return;
    swallow(e);
    // A level chosen with ↑ or Alt+scroll wins over the element right under the mouse.
    const el = current && e.target instanceof Node && current.contains(e.target) ? current : e.target instanceof Element ? e.target : current;
    if (!el) return;
    // Alt+Shift+click opens the CSS, so Shift only keeps picking on for plain mentions.
    if (!e.shiftKey || e.altKey) setPicking(false);
    send(el, e.altKey ? (e.shiftKey ? 'css' : 'open') : 'pick');
  }, true);

  addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyX') {
      e.preventDefault();
      setPicking(!picking);
    } else if (e.key === 'Escape' && picking) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setPicking(false);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && picking && current) {
      e.preventDefault();
      e.stopImmediatePropagation();
      climb(e.key === 'ArrowUp');
    }
  }, true);

  addEventListener('scroll', () => current && highlight(current), { capture: true, passive: true });
  toggle.addEventListener('click', () => setPicking(!picking));

  document.documentElement.appendChild(host);
  report(`picker loaded on ${location.href}`);

  // On when the page first opens, since opening it means you want to pick. A refresh shouldn't re-arm it.
  let alreadyStarted = false;
  try {
    alreadyStarted = sessionStorage.getItem('elementToClaudeStarted') === '1';
    sessionStorage.setItem('elementToClaudeStarted', '1');
  } catch {
    // Blocked storage only means it can start on again after a refresh.
  }
  if (startOn && !alreadyStarted) setPicking(true);
})();
