/* Tema: terang secara bawaan; gelap hanya bila dipilih pengguna (tombol di header). Disimpan di localStorage "tm_theme_v1". */
(function () {
  var K = "tm_theme_v1", r = document.documentElement;
  function get() { try { return localStorage.getItem(K) === "dark" ? "dark" : "light"; } catch (e) { return "light"; } }
  function apply(t) {
    if (t === "dark") r.setAttribute("data-theme", "dark"); else r.removeAttribute("data-theme");
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", t === "dark" ? "#0c0a09" : "#4f46e5");
    var b = document.getElementById("bTheme");
    if (b) {
      b.setAttribute("aria-pressed", t === "dark" ? "true" : "false");
      var s = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
      b.setAttribute("aria-label", s); b.setAttribute("title", s);
    }
  }
  apply(get());
  document.addEventListener("DOMContentLoaded", function () {
    apply(get());
    var b = document.getElementById("bTheme");
    if (b) b.onclick = function () {
      var n = r.getAttribute("data-theme") === "dark" ? "light" : "dark";
      try { localStorage.setItem(K, n); } catch (e) {}
      apply(n);
    };
    /* menu hamburger untuk halaman statis (app.js sudah memasangnya di halaman utama) */
    var mb = document.getElementById("bMenu"), top = document.querySelector(".top");
    if (mb && top && !mb.onclick) mb.onclick = function () {
      var o = !top.classList.contains("nav-open");
      top.classList.toggle("nav-open", o); mb.setAttribute("aria-expanded", o);
    };
  });
})();
