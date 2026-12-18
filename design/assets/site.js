/* WhatsApp MCP — shared prototype behaviour. No dependencies. Works from file://. */

/* Swap the product name, domain, or repo here; every [data-brand] node follows. */
window.BRAND = Object.assign({
  name: "WhatsApp MCP",
  domain: "whatsapp-mcp.example",
  repo: "https://github.com/reeyank/whatsapp-mcp",
  repoLabel: "reeyank/whatsapp-mcp",
  support: "support@whatsapp-mcp.example"
}, window.BRAND || {});

(function () {
  var doc = document.documentElement;
  doc.classList.remove("no-js");
  var B = window.BRAND;

  function applyBrand() {
    document.querySelectorAll("[data-brand]").forEach(function (el) {
      var key = el.getAttribute("data-brand");
      if (B[key] != null) el.textContent = B[key];
    });
    document.querySelectorAll("[data-brand-href]").forEach(function (el) {
      var key = el.getAttribute("data-brand-href");
      if (B[key] != null) el.setAttribute("href", (key === "support" ? "mailto:" : "") + B[key]);
    });
    if (document.title) document.title = document.title.replace(/WhatsApp MCP/g, B.name);
  }

  function setTheme(t) {
    doc.setAttribute("data-theme", t);
    try { localStorage.setItem("wamcp-theme", t); } catch (e) {}
    document.querySelectorAll(".theme-toggle").forEach(function (b) {
      b.setAttribute("aria-label", t === "dark" ? "Switch to light theme" : "Switch to dark theme");
      b.setAttribute("aria-pressed", String(t === "light"));
    });
  }

  function initTheme() {
    setTheme(doc.getAttribute("data-theme") || "dark");
    document.querySelectorAll(".theme-toggle").forEach(function (b) {
      b.addEventListener("click", function () { setTheme(doc.getAttribute("data-theme") === "light" ? "dark" : "light"); });
    });
  }

  function initNav() {
    var nav = document.querySelector(".site-nav");
    if (nav) {
      var onScroll = function () { nav.classList.toggle("is-scrolled", window.scrollY > 8); };
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
    }
    var btn = document.querySelector(".nav-menu-btn");
    var menu = document.getElementById(btn ? btn.getAttribute("aria-controls") : "");
    if (btn && menu) {
      var close = function () { menu.classList.remove("is-open"); btn.setAttribute("aria-expanded", "false"); };
      btn.addEventListener("click", function () {
        var open = !menu.classList.contains("is-open");
        menu.classList.toggle("is-open", open);
        btn.setAttribute("aria-expanded", String(open));
        if (open) { var first = menu.querySelector("a,button"); if (first) first.focus(); }
      });
      menu.addEventListener("click", function (e) { if (e.target.closest("a")) close(); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && menu.classList.contains("is-open")) { close(); btn.focus(); } });
      window.addEventListener("resize", function () { if (window.innerWidth > 860) close(); });
    }
  }

  var COPY_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="2"/><path d="M10.5 5V3.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3.5V9A1.5 1.5 0 0 0 4 10.5h1"/></svg>';
  var CHECK_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (res) {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch (e) {}
      document.body.removeChild(ta); res();
    });
  }

  function initCode() {
    document.querySelectorAll(".code pre").forEach(function (pre) {
      if (!pre.hasAttribute("tabindex")) pre.tabIndex = 0;
      if (!pre.hasAttribute("aria-label")) {
        var head = pre.closest(".code").querySelector(".code-head span");
        pre.setAttribute("aria-label", "Code: " + (head ? head.textContent : "snippet"));
      }
    });
  }

  function initScrollRegions() {
    var seen = {};
    document.querySelectorAll(".table-wrap, .tbl-wrap").forEach(function (w) {
      if (w.hasAttribute("tabindex")) return;
      w.tabIndex = 0;
      w.setAttribute("role", "region");
      var sec = w.closest("section, article");
      var h = sec && sec.querySelector("h1, h2, h3");
      var base = "Table" + (h ? ": " + h.textContent.replace(/^#/, "").trim() : "");
      seen[base] = (seen[base] || 0) + 1;
      w.setAttribute("aria-label", seen[base] > 1 ? base + " (" + seen[base] + ")" : base);
    });
  }

  function initCopy() {
    document.querySelectorAll("[data-copy]").forEach(function (btn) {
      if (!btn.innerHTML.trim()) btn.innerHTML = COPY_ICON + "<span>Copy</span>";
      btn.addEventListener("click", function () {
        var sel = btn.getAttribute("data-copy");
        var src = sel ? document.querySelector(sel) : btn.closest(".code").querySelector("pre");
        var text = (src.value != null ? src.value : src.innerText).replace(/^\$ /gm, "").trim();
        copyText(text).then(function () {
          var label = btn.querySelector("span");
          var prev = label ? label.textContent : "";
          btn.setAttribute("data-copied", "true");
          var icon = btn.querySelector("svg"); if (icon) icon.outerHTML = CHECK_ICON;
          if (label) label.textContent = "Copied";
          var live = document.getElementById("live-region"); if (live) live.textContent = "Copied to clipboard";
          setTimeout(function () {
            btn.removeAttribute("data-copied");
            var i2 = btn.querySelector("svg"); if (i2) i2.outerHTML = COPY_ICON;
            if (label) label.textContent = prev;
          }, 1600);
        });
      });
    });
  }

  /* WAI-ARIA tabs: [role=tablist] > [role=tab][aria-controls]. Arrow keys move focus. */
  function initTabs() {
    document.querySelectorAll('[role="tablist"]').forEach(function (list) {
      var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
      function select(tab, focus) {
        tabs.forEach(function (t) {
          var on = t === tab;
          t.setAttribute("aria-selected", String(on));
          t.tabIndex = on ? 0 : -1;
          var p = document.getElementById(t.getAttribute("aria-controls"));
          if (p) p.hidden = !on;
        });
        if (focus) tab.focus();
        list.dispatchEvent(new CustomEvent("tabchange", { detail: { tab: tab } }));
      }
      tabs.forEach(function (t, i) {
        t.addEventListener("click", function () { select(t); });
        t.addEventListener("keydown", function (e) {
          var n = null;
          if (e.key === "ArrowRight") n = tabs[(i + 1) % tabs.length];
          if (e.key === "ArrowLeft") n = tabs[(i - 1 + tabs.length) % tabs.length];
          if (e.key === "Home") n = tabs[0];
          if (e.key === "End") n = tabs[tabs.length - 1];
          if (n) { e.preventDefault(); select(n, true); }
        });
      });
      var current = tabs.filter(function (t) { return t.getAttribute("aria-selected") === "true"; })[0] || tabs[0];
      if (current) select(current);
    });
  }

  function initReveal() {
    var els = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window) || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      els.forEach(function (el) { el.classList.add("is-in"); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("is-in"); io.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    els.forEach(function (el) { io.observe(el); });
  }

  /* Decorative, deliberately non-scannable QR-style pattern. Never a real pairing code. */
  window.drawFakeQR = function (svg, seed) {
    var n = 29, s = seed || 7, cells = [];
    function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
    function inFinder(x, y) {
      return (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
    }
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      if (inFinder(x, y)) continue;
      if (rnd() > 0.52) cells.push('<rect x="' + x + '" y="' + y + '" width="1" height="1"/>');
    }
    function finder(x, y) {
      return '<rect x="' + (x + 0.5) + '" y="' + (y + 0.5) + '" width="6" height="6" rx="1.4" fill="none" stroke="currentColor" stroke-width="1"/>' +
             '<rect x="' + (x + 2) + '" y="' + (y + 2) + '" width="3" height="3" rx="0.7"/>';
    }
    svg.setAttribute("viewBox", "-2 -2 " + (n + 4) + " " + (n + 4));
    svg.innerHTML = '<g fill="currentColor">' + cells.join("") + finder(0, 0) + finder(n - 7, 0) + finder(0, n - 7) + '</g>';
  };

  function initQR() {
    document.querySelectorAll("svg[data-fake-qr]").forEach(function (svg, i) { window.drawFakeQR(svg, Number(svg.getAttribute("data-fake-qr")) || 11 + i); });
  }

  function ready(fn) { if (document.readyState !== "loading") fn(); else document.addEventListener("DOMContentLoaded", fn); }
  ready(function () {
    applyBrand(); initTheme(); initNav(); initCode(); initScrollRegions(); initCopy(); initTabs(); initReveal(); initQR();
    document.querySelectorAll("[data-year]").forEach(function (el) { el.textContent = new Date().getFullYear(); });
  });
})();
