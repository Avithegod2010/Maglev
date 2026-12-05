// Progressive extras. The page works without this file: the buttons it shows start out hidden.
(function () {
  // Close the phone menu after a link in it is chosen (it is a plain <details> without this).
  document.querySelectorAll('details.menu a').forEach(function (a) {
    a.addEventListener('click', function () { a.closest('details').open = false; });
  });

  // Copy buttons (the signing fingerprint).
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    var src = document.getElementById(btn.dataset.copy);
    if (!src || !navigator.clipboard) return;
    btn.hidden = false;
    var label = btn.querySelector('span');
    btn.addEventListener('click', function () {
      navigator.clipboard.writeText(src.textContent.trim()).then(
        function () { label.textContent = 'Copied'; setTimeout(function () { label.textContent = 'Copy'; }, 2000); },
        function () { label.textContent = 'Select and copy'; },
      );
    });
  });

  // The UPI link only does something on Android; elsewhere the code and the ID are enough.
  if (/Android/i.test(navigator.userAgent)) {
    document.querySelectorAll('[data-upi-link]').forEach(function (a) { a.hidden = false; });
  }

  // A link to a closed <details> (or an element inside one, such as #note-1) opens it.
  function openTarget() {
    var t = location.hash && document.getElementById(location.hash.slice(1));
    var d = t && (t.tagName === 'DETAILS' ? t : t.closest('details'));
    if (d) d.open = true;
  }
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    var t = document.getElementById(a.getAttribute('href').slice(1));
    var d = t && t.closest('details');
    if (d) d.open = true;
  });
  window.addEventListener('hashchange', openTarget);
  openTarget();
})();
