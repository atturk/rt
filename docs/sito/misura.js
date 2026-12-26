/* Statistiche del sito con Umami: senza cookie, nessun dato personale, solo numeri aggregati.
   Conta le visite, fino a quale atto arriva chi legge e i clic sui pulsanti principali.
   Rispetta «Do Not Track» del browser. Finché UMAMI_ID è vuoto non carica niente. */
(function () {
  var UMAMI_ID = 'fefd36ca-c173-42eb-8a4e-aff462f29c18';
  if (!UMAMI_ID) return;

  var s = document.createElement('script');
  s.defer = true;
  s.src = 'https://cloud.umami.is/script.js';
  s.setAttribute('data-website-id', UMAMI_ID);
  s.setAttribute('data-do-not-track', 'true');
  document.head.appendChild(s);

  // Gli eventi partiti prima che lo script di Umami sia pronto aspettano in coda.
  var coda = [];
  function segna(nome, dati) {
    if (window.umami && window.umami.track) window.umami.track(nome, dati);
    else coda.push([nome, dati]);
  }
  s.addEventListener('load', function () {
    coda.splice(0).forEach(function (e) { segna(e[0], e[1]); });
  });

  var ultimoSalto = { id: '', t: 0 };

  // Atti guardati: una volta per visita della pagina, quando l'atto resta a metà schermo per almeno un secondo
  // (così un salto dall'indice o uno scorrimento veloce non contano gli atti attraversati).
  if ('IntersectionObserver' in window) {
    var attesa = {};
    var oss = new IntersectionObserver(function (voci) {
      voci.forEach(function (v) {
        var el = v.target, id = el.id;
        if (v.isIntersecting) {
          attesa[id] = setTimeout(function () {
            // «salto»: ci è arrivato da un pulsante o dall'indice negli ultimi 5 secondi, non scorrendo.
            var salto = ultimoSalto.id === id && Date.now() - ultimoSalto.t < 5000;
            segna('atto', { atto: id, arrivo: salto ? 'salto' : 'scorrendo' });
            oss.unobserve(el);
          }, 1000);
        } else clearTimeout(attesa[id]);
      });
    }, { threshold: 0.5 });
    document.querySelectorAll('section.atto[id]').forEach(function (el) { oss.observe(el); });
  }

  // Clic sui pulsanti che contano: salti interni (indice, «Scarica RT», «Guarda come funziona»…), Scarica, donazioni, community, feedback, guida, GitHub.
  function verso(a) {
    var interno = a.getAttribute('href');
    if (interno && interno.charAt(0) === '#' && interno.length > 1) return 'salto-' + interno.slice(1);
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
    if (!dove) return;
    if (dove.indexOf('salto-') === 0) ultimoSalto = { id: dove.slice(6), t: Date.now() };
    // da dove parte il clic: indice laterale, testata, apertura o resto della pagina
    var zona = a.closest('.capitoli') ? 'indice' : a.closest('header') ? 'testata' : a.closest('.landing') ? 'apertura' : 'pagina';
    segna('clic', { verso: dove, da: zona });
  }, true);
})();
