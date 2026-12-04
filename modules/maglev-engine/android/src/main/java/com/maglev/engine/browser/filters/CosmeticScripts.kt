package com.maglev.engine.browser.filters

/**
 * The JavaScript Maglev puts in pages for element hiding (design: handbook/designs/filter-engine.md, "Cosmetic filtering
 * and scriptlets"). Three pieces:
 *
 *  - [start]: runs at document start in every frame, in the page's world. It asks Maglev for the frame's CSS before
 *    anything else of the page runs and adds it as a constructed stylesheet (a `<style>` element is the fallback). A
 *    constructed stylesheet needs no `documentElement` yet and isn't held back by the page's Content-Security-Policy.
 *  - the hider ([HIDER_BODY]): the generic hider and the procedural filter runner. It runs in an isolated world when
 *    the WebView has one, so the page can't tamper with it, and otherwise inside [start], in the page's world.
 *  - [isolated]: the isolated world's entry, which asks for its data through `maglevHider.postMessage` and gets the
 *    answer on `onmessage`.
 *
 * Every page-facing name is short and inside a function: the page can see the bridge object either way.
 */
object CosmeticScripts {
    /** The name of the JavaScript interface on every frame, and the web-message object in the isolated world. */
    const val BRIDGE_NAME = "MaglevFilters"
    const val WORLD_OBJECT = "maglevHider"
    const val WORLD_NAME = "maglev"

    /**
     * The hider. `host` is `{ask(kind, payload, cb), sheet(cssText)}`; `r` is the answer for the frame:
     * `{css, procedural, exceptions, generichide}`. `ask("ids", {classes, ids, exceptions}, cb)` calls `cb(selectors)`.
     */
    private const val HIDER_BODY = """
  function Hider(host, r) {
    var exceptions = r.exceptions || [];
    var seenC = {}, seenI = {}, newC = [], newI = [], gTimer = 0;
    var BATCH = 400;
    // Generic hider: the class and id names the page has, asked for in batches.
    function note(el) {
      if (el.nodeType !== 1) return;
      var id = el.id;
      if (id && typeof id === 'string' && !seenI[id]) { seenI[id] = 1; newI.push(id); }
      var cl = el.classList;
      if (cl) for (var i = 0; i < cl.length; i++) { var c = cl[i]; if (!seenC[c]) { seenC[c] = 1; newC.push(c); } }
    }
    function scan(root) {
      note(root);
      if (root.querySelectorAll) {
        var all = root.querySelectorAll('[class],[id]');
        for (var i = 0; i < all.length; i++) note(all[i]);
      }
    }
    function flush() {
      gTimer = 0;
      var c = newC.splice(0, BATCH), n = newI.splice(0, BATCH);
      if (c.length || n.length) {
        host.ask('ids', { classes: c, ids: n, exceptions: exceptions }, function (sel) {
          if (sel && sel.length) host.sheet(rulesOf(sel));
        });
      }
      if (newC.length || newI.length) later();
    }
    function later() { if (!gTimer) gTimer = setTimeout(flush, 300); }

    // Procedural filters and filters with an action.
    var procs = [];
    for (var p = 0; p < (r.procedural || []).length; p++) {
      try { procs.push(JSON.parse(r.procedural[p])); } catch (e) {}
    }
    function regexOf(arg) {
      var m = /^\/(.+)\/([imsu]*)$/.exec(arg);
      try { return m ? new RegExp(m[1], m[2]) : null; } catch (e) { return null; }
    }
    function textMatch(arg, text) {
      var re = regexOf(arg);
      return re ? re.test(text) : text.indexOf(arg) !== -1;
    }
    function unquote(s) { s = s.trim(); return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s; }
    function nameValue(arg) {
      var eq = arg.indexOf('=');
      return eq < 0 ? [unquote(arg), null] : [unquote(arg.slice(0, eq)), unquote(arg.slice(eq + 1))];
    }
    function globRe(s) {
      var re = regexOf(s);
      if (re) return re;
      try { return new RegExp('^' + s.replace(/[.+?^()|[\]\\{}$]/g, '\\$&').replace(/\*/g, '.*') + '$'); } catch (e) { return null; }
    }
    function attrMatch(el, arg) {
      var nv = nameValue(arg), nr = globRe(nv[0]), vr = nv[1] === null ? null : globRe(nv[1]);
      var names = el.getAttributeNames();
      for (var i = 0; i < names.length; i++) {
        if (!nr.test(names[i])) continue;
        if (vr === null || vr.test(el.getAttribute(names[i]))) return true;
      }
      return false;
    }
    function cssMatch(el, arg, pseudo) {
      var c = arg.indexOf(':');
      if (c < 0) return false;
      var prop = arg.slice(0, c).trim(), re = globRe(arg.slice(c + 1).trim());
      return !!re && re.test(getComputedStyle(el, pseudo || null).getPropertyValue(prop));
    }
    function within(els, sel) {
      var out = [];
      for (var i = 0; i < els.length; i++) { var f = els[i].querySelectorAll(sel); for (var j = 0; j < f.length; j++) out.push(f[j]); }
      return out;
    }
    function find(f) {
      var els = null, ops = f.selector || [];
      for (var i = 0; i < ops.length; i++) {
        var t = ops[i].type, a = ops[i].arg;
        if (t === 'css-selector') els = els === null ? Array.prototype.slice.call(document.querySelectorAll(a)) : within(els, a);
        else if (els === null) return [];
        else if (t === 'has-text') els = els.filter(function (e) { return textMatch(a, e.textContent || ''); });
        else if (t === 'min-text-length') els = els.filter(function (e) { return (e.textContent || '').length >= +a; });
        else if (t === 'matches-attr') els = els.filter(function (e) { return attrMatch(e, a); });
        else if (t === 'matches-css') els = els.filter(function (e) { return cssMatch(e, a, null); });
        else if (t === 'matches-css-before') els = els.filter(function (e) { return cssMatch(e, a, '::before'); });
        else if (t === 'matches-css-after') els = els.filter(function (e) { return cssMatch(e, a, '::after'); });
        else if (t === 'matches-path') { if (!textMatch(a, location.pathname + location.search)) return []; }
        else if (t === 'upward') {
          var n = /^\d+$/.test(a) ? +a : 0, up = [];
          for (var k = 0; k < els.length; k++) {
            var u = els[k];
            if (n) { for (var s = 0; s < n && u; s++) u = u.parentElement; } else u = els[k].parentElement && els[k].parentElement.closest(a);
            if (u) up.push(u);
          }
          els = up;
        } else if (t === 'xpath') {
          var xs = [];
          for (var m = 0; m < els.length; m++) {
            try {
              var snap = document.evaluate(a, els[m], null, 7, null);
              for (var q = 0; q < snap.snapshotLength; q++) xs.push(snap.snapshotItem(q));
            } catch (e) {}
          }
          els = xs;
        } else return [];
      }
      return els || [];
    }
    function apply(f, els) {
      var act = f.action;
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (!act) e.style.setProperty('display', 'none', 'important');
        else if (act.type === 'remove') e.remove();
        else if (act.type === 'style') e.style.cssText += ';' + act.arg;
        else if (act.type === 'remove-attr') e.removeAttribute(act.arg);
        else if (act.type === 'remove-class') e.classList.remove(act.arg);
      }
    }
    // A run that is slow backs off, so a heavy page isn't made heavier by the filters.
    var pTimer = 0, gap = 250;
    function runProcs() {
      pTimer = 0;
      var t0 = Date.now();
      for (var i = 0; i < procs.length; i++) {
        try { apply(procs[i], find(procs[i])); } catch (e) {}
      }
      var spent = Date.now() - t0;
      if (spent > 40) gap = Math.min(gap * 2, 4000);
    }
    function laterProcs() { if (procs.length && !pTimer) pTimer = setTimeout(runProcs, gap); }

    function observe() {
      var root = document.documentElement;
      if (!root) return false;
      new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++) {
          var m = list[i];
          if (m.type === 'attributes') { note(m.target); }
          else for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
        }
        if (!r.generichide) later();
        laterProcs();
      }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id'] });
      return true;
    }
    function begin() {
      if (document.documentElement) scan(document.documentElement);
      if (!r.generichide) later();
      laterProcs();
    }
    if (!observe()) {
      var w = new MutationObserver(function () { if (observe()) { w.disconnect(); begin(); } });
      w.observe(document, { childList: true });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin, { once: true });
    else begin();
  }
"""

    /** Adds CSS to the document: a constructed stylesheet, or a `<style>` element where those aren't available. */
    private const val SHEET = """
  function addSheet(css) {
    if (!css) return;
    try {
      var s = new CSSStyleSheet();
      s.replaceSync(css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([s]);
      return;
    } catch (e) {}
    var st = document.createElement('style');
    st.textContent = css;
    var add = function () { var h = document.head || document.documentElement; if (h) { h.appendChild(st); return true; } return false; };
    if (!add()) { var w = new MutationObserver(function () { if (add()) w.disconnect(); }); w.observe(document, { childList: true }); }
  }
  function rulesOf(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(list[i] + '{display:none!important}');
    return out.join('\n');
  }
"""

    /**
     * Scriptlets run first thing, in the page's world, before the page's own scripts. `eval` goes through the page's
     * Content-Security-Policy: a page that forbids it (and inline scripts) runs without scriptlets.
     */
    private const val SCRIPTLETS = """
    if (r.script) {
      try { (0, eval)(r.script); } catch (e) {
        try {
          var sc = document.createElement('script');
          sc.textContent = r.script;
          (document.head || document.documentElement).appendChild(sc);
          sc.remove();
        } catch (e2) {}
      }
    }
"""

    /**
     * Requests WebView never shows to `shouldInterceptRequest`: a page's own `WebSocket`, and `navigator.sendBeacon`
     * (a keep-alive load that may not pass through it either; asking costs one yes/no, so it is covered, not assumed).
     * Each asks Maglev, which answers only true or false.
     *
     * A blocked socket fails the way it does under a desktop blocker: the constructor still returns a real WebSocket, so
     * `instanceof`, `WebSocket.OPEN` and the prototype keep working, and it ends with `error` then `close`. That socket
     * is aimed at a closed local port, so nothing leaves the phone, and `url` still reads as what the page asked for.
     * A blocked beacon returns false, which is what a refused one returns.
     */
    private const val SOCKETS = """
    try {
      var NativeSocket = window.WebSocket;
      if (NativeSocket && typeof b.blockSocket === 'function') {
        window.WebSocket = new Proxy(NativeSocket, {
          construct: function (target, args, newTarget) {
            var asked = null, blocked = false;
            try { asked = String(new URL(String(args[0]), document.baseURI)); } catch (e) {}
            if (asked !== null && /^wss?:/i.test(asked)) {
              try { blocked = b.blockSocket(asked); } catch (e) {}
            }
            if (!blocked) return Reflect.construct(target, args, newTarget);
            var dead = Reflect.construct(target, ['ws://127.0.0.1:1/'].concat(args.slice(1)), newTarget);
            try { Object.defineProperty(dead, 'url', { value: asked, configurable: true }); } catch (e) {}
            return dead;
          }
        });
      }
    } catch (e) {}
    try {
      var nativeBeacon = window.Navigator && Navigator.prototype.sendBeacon;
      if (nativeBeacon && typeof b.blockBeacon === 'function') {
        Navigator.prototype.sendBeacon = new Proxy(nativeBeacon, {
          apply: function (target, self, args) {
            var blocked = false;
            try { blocked = b.blockBeacon(String(new URL(String(args[0]), document.baseURI))); } catch (e) {}
            return blocked ? false : Reflect.apply(target, self, args);
          }
        });
      }
    } catch (e) {}
"""

    /**
     * A blocked frame is answered with an empty transparent page, so no error box can show. Where the page can tell which
     * `<iframe src>` was refused, it also collapses that frame: each iframe the page has (swept once at start) or adds is
     * checked with the same yes/no as the network check. Addresses resolve against the document's base URL, as the
     * browser does.
     */
    private const val FRAMES = """
    try {
      if (typeof b.blockFrame === 'function') {
        var checkedFrames = new WeakMap();
        // A frame this script hid keeps the inline display it had (and its priority) in data-maglev-hid, so a page that
        // later points the frame at an allowed address, or drops its src, gets the frame back as the page had it.
        var collapseFrame = function (f) {
          var s = f.getAttribute('src');
          if (checkedFrames.get(f) === s) return;
          checkedFrames.set(f, s);
          var refused = false;
          try {
            if (s) {
              var u = String(new URL(s, document.baseURI));
              refused = /^https?:/i.test(u) && b.blockFrame(u);
            }
          } catch (e) {}
          var kept = f.getAttribute('data-maglev-hid');
          if (refused) {
            if (kept === null) {
              f.setAttribute('data-maglev-hid', f.style.getPropertyValue('display') + '|' + f.style.getPropertyPriority('display'));
              f.style.setProperty('display', 'none', 'important');
            }
          } else if (kept !== null) {
            var cut = kept.lastIndexOf('|');
            var was = kept.slice(0, cut);
            f.removeAttribute('data-maglev-hid');
            if (was) f.style.setProperty('display', was, kept.slice(cut + 1));
            else f.style.removeProperty('display');
          }
        };
        var sweepFrames = function (root) {
          if (root.nodeType !== 1) return;
          if (root.localName === 'iframe' || root.localName === 'frame') collapseFrame(root);
          var inner = root.querySelectorAll ? root.querySelectorAll('iframe[src],frame[src]') : [];
          for (var i = 0; i < inner.length; i++) collapseFrame(inner[i]);
        };
        new MutationObserver(function (list) {
          for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (m.type === 'attributes') sweepFrames(m.target);
            else for (var j = 0; j < m.addedNodes.length; j++) sweepFrames(m.addedNodes[j]);
          }
        }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
        // Frames parsed before this script's observer existed are checked once now.
        if (document.documentElement) sweepFrames(document.documentElement);
      }
    } catch (e) {}
"""

    /**
     * The start script, registered with `addDocumentStartJavaScript` (or run by `evaluateJavascript` on a WebView without
     * it). [withHider] puts the hider in the page's world; it is false when an isolated world carries it instead.
     * [once] guards against running twice in one document, which only the `evaluateJavascript` route can do.
     */
    fun start(withHider: Boolean, once: Boolean): String = buildString {
        append("(function(){\n  try {\n")
        if (once) append("    if (window.__mgfOnce) return; window.__mgfOnce = 1;\n")
        append("    var b = window.$BRIDGE_NAME;\n")
        append("    if (!b || typeof b.forUrl !== 'function') return;\n")
        append("    var top = false; try { top = window.top === window; } catch (e) {}\n")
        append("    var r = JSON.parse(b.forUrl(location.href, top));\n")
        // An empty answer ({}: blocking is off for the page, or nothing is ready) carries no `generichide`.
        append("    if (!r || typeof r.generichide !== 'boolean') return;\n")
        append("  ")
        append(SHEET)
        append("    if (r.css && r.css.length) addSheet(rulesOf(r.css));\n")
        append(SCRIPTLETS)
        append(SOCKETS)
        append(FRAMES)
        if (withHider) {
            append(HIDER_BODY)
            append(
                """
    if ((r.procedural && r.procedural.length) || !r.generichide) Hider({
      sheet: addSheet,
      ask: function (kind, payload, cb) {
        try { var a = JSON.parse(b.hiddenIds(JSON.stringify(payload.classes), JSON.stringify(payload.ids), JSON.stringify(payload.exceptions))); cb(a.selectors || []); } catch (e) {}
      }
    }, r);
"""
            )
        }
        append("  } catch (e) {}\n})();\n")
    }

    /**
     * The isolated world's script. It asks for the frame's data once and builds the hider on the answer. Replies to `ids`
     * carry the request number `n` the question had.
     */
    fun isolated(): String = buildString {
        append("(function(){\n  try {\n    var h = window.$WORLD_OBJECT;\n    if (!h) return;\n")
        append(SHEET)
        append(HIDER_BODY)
        append(
            """
    var waiting = {}, seq = 0, started = false;
    h.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'init' && !started) {
        started = true;
        if (m.css && m.css.length) addSheet(rulesOf(m.css));
        if ((m.procedural && m.procedural.length) || m.generichide === false) {
          Hider({
            sheet: addSheet,
            ask: function (kind, payload, cb) {
              var n = ++seq; waiting[n] = cb;
              payload.t = 'ids'; payload.n = n;
              h.postMessage(JSON.stringify(payload));
            }
          }, m);
        }
      } else if (m.t === 'ids' && waiting[m.n]) {
        var cb = waiting[m.n]; delete waiting[m.n]; cb(m.selectors || []);
      }
    };
    h.postMessage(JSON.stringify({ t: 'init', url: location.href }));
"""
        )
        append("  } catch (e) {}\n})();\n")
    }
}
