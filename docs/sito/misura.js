/* Statistiche del sito con GoatCounter: senza cookie, nessun dato personale, solo numeri aggregati.
   Conta le visite, fino a quale atto arriva chi legge e i clic sui pulsanti principali.
   Rispetta «Do Not Track» del browser. Finché GOATCOUNTER è vuoto non carica niente. */
(function () {
  var GOATCOUNTER = ''; // il codice scelto all'iscrizione: «xxx» per xxx.goatcounter.com
  if (!GOATCOUNTER || navigator.doNotTrack === '1') return;

  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://gc.zgo.at/count.js';
  s.setAttribute('data-goatcounter', 'https://' + GOATCOUNTER + '.goatcounter.com/count');
  document.head.appendChild(s);

  // Ogni evento è un nome (atto-verifica, clic-scarica-mac...). Quelli partiti prima che lo script sia pronto aspettano in coda.
  var coda = [];
  function segna(nome, valore) {
    var p = nome + '-' + valore;
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: p, title: p, event: true });
    else coda.push([nome, valore]);
  }
  s.addEventListener('load', function () {
    coda.splice(0).forEach(function (e) { segna(e[0], e[1]); });
  });

  // Atti guardati: una volta per visita della pagina, quando l'atto resta a metà schermo per almeno un secondo
  // (così un salto dall'indice o uno scorrimento veloce non contano gli atti attraversati).
  if ('IntersectionObserver' in window) {
    var attesa = {};
    var oss = new IntersectionObserver(function (voci) {
      voci.forEach(function (v) {
        var el = v.target, id = el.id;
        if (v.isIntersecting) {
          attesa[id] = setTimeout(function () { segna('atto', id); oss.unobserve(el); }, 1000);
        } else clearTimeout(attesa[id]);
      });
    }, { threshold: 0.5 });
    document.querySelectorAll('section.atto[id]').forEach(function (el) { oss.observe(el); });
  }

  // Clic sui pulsanti che contano: Scarica, donazioni, community, feedback, guida, GitHub.
  function verso(a) {
    var f = a.getAttribute('data-file');
    if (f) return 'scarica-' + f;
    var h = a.href || '';
    if (/ko-fi\.com/.test(h)) return 'ko-fi';
    if (/t\.me\//.test(h)) return 'telegram';
    if (/discord\.gg/.test(h)) return 'discord';
    if (/tally\.so/.test(h)) return 'feedback';
    if (/github\.com\/atturk\/rt\/releases\/download/.test(h)) return 'file-' + (/\.dmg/.test(h) ? 'mac' : /\.exe|\.msi/.test(h) ? 'win' : 'altro');
    if (/github\.com/.test(h)) return 'github';
    if (/chiave\.html/.test(h)) return 'guida-chiave';
    if (/installa\.html/.test(h)) return 'come-installare';
    if (/\/guida\//.test(h)) return 'guida';
    return '';
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var dove = verso(a);
    if (dove) segna('clic', dove);
  }, true);
})();
