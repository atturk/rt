// Pagina dopo il download: avvia il download (se arriva da un pulsante Scarica con ?avvia=1),
// mostra le istruzioni del sistema di chi visita e prepara i link di aiuto.
(function () {
  // Da compilare quando ci sono: link del gruppo Telegram, del server Discord, del modulo di feedback (Tally)
  // e della guida «La tua chiave in 3 minuti». Finché sono vuoti i link restano segnaposto.
  var LINK = { telegram: 'https://t.me/+6isfKTAFLc9jMGI0', discord: 'https://discord.gg/caqnzNyXnE', feedback: 'https://tally.so/r/PR64W1', chiave: 'chiave.html' };

  var q = new URLSearchParams(location.search);
  var ua = navigator.userAgent || '';
  var os = q.get('os');
  if (os !== 'mac' && os !== 'win') os = /Win/i.test(ua) ? 'win' : 'mac';

  // Istruzioni del sistema scelto
  var schede = document.querySelectorAll('.scelta button'), liste = document.querySelectorAll('.lista');
  function mostra(o) {
    os = o;
    schede.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.os === o)); });
    liste.forEach(function (l) { l.hidden = l.dataset.os !== o; });
  }
  schede.forEach(function (b) { b.addEventListener('click', function () { mostra(b.dataset.os); }); });
  mostra(os);

  // Download: prima l'ultima release da GitHub, se non risponde la versione con cui è stato compilato il sito
  var riprova = document.getElementById('riprova');
  var versione = riprova.dataset.versione || '';
  var file = riprova.dataset[os] || riprova.href;
  riprova.href = file;
  function parti(url) {
    riprova.href = url;
    if (q.get('avvia') === '1') {
      q.delete('avvia');
      history.replaceState(null, '', location.pathname + '?' + q.toString());
      location.href = url;
    }
  }
  var fatto = false;
  function una(url) { if (!fatto) { fatto = true; parti(url); } }
  setTimeout(function () { una(file); }, 2500);
  if (window.fetch) {
    fetch('https://api.github.com/repos/atturk/rt/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rel) {
        var re = os === 'mac' ? /-macos-arm64\.dmg$/ : /-windows-x64-setup\.exe$/;
        var a = rel && rel.assets && rel.assets.filter(function (x) { return re.test(x.name); })[0];
        if (rel && rel.tag_name) versione = rel.tag_name.replace(/^v/, '');
        una(a ? a.browser_download_url : file);
      })
      .catch(function () { una(file); });
  } else una(file);

  // Link di aiuto: il modulo riceve versione e sistema, come farà la sezione Feedback dell'app
  function collega(sel, url, extra) {
    var el = document.querySelector(sel);
    if (!el || !url) return;
    el.href = extra ? url + (url.indexOf('?') < 0 ? '?' : '&') + extra() : url;
    el.removeAttribute('data-segnaposto');
  }
  collega('a[href="#segnaposto-telegram"]', LINK.telegram);
  collega('a[href="#segnaposto-discord"]', LINK.discord);
  collega('a[href="#segnaposto-guida-chiave"]', LINK.chiave);
  collega('#feedback', LINK.feedback, function () {
    return 'versione=' + encodeURIComponent(versione) + '&sistema=' + encodeURIComponent(os === 'mac' ? 'macOS' : 'Windows');
  });
})();
