# Altri dispositivi

Apri RT da un telefono, un tablet o un altro computer, oppure collega un agente alle tue lezioni.
Tutto si trova in **Impostazioni › Accesso da altri dispositivi**.

RT gira sempre sul tuo computer: l'altro dispositivo apre la stessa interfaccia nel browser, con le stesse lezioni. Se il computer è spento o RT è chiuso, dal telefono non si apre.

| Dove sei | Cosa usi |
| --- | --- |
| A casa, o con l'hotspot del tuo telefono | **Stessa rete Wi‑Fi** |
| Fuori casa, all'università, in biblioteca | **Tailscale** |

## Il QR

Entrambe le strade finiscono con un QR da inquadrare con la fotocamera del telefono.
Il link del QR funziona una volta sola e scade dopo 5 minuti: se scade, premi **Crea un nuovo QR**.
Dopo l'accesso il dispositivo resta collegato per 30 giorni.

## La lavagna su un altro dispositivo

Dallo Studio, sulla lavagna, **Apri su un altro dispositivo** crea un QR che porta direttamente lì. Leggi [Lavagna](/guida/lavagna#lavagna-su-un-altro-dispositivo).

Su un dispositivo già collegato basta aprire RT: se sul computer è aperta una lezione, propone la sua lavagna.

## Il ripasso su un altro dispositivo

Apri **Domande**: il ripasso cominciato sul computer riprende da dove era arrivato. Leggi [Ripasso](/guida/ripasso#su-piu-dispositivi).

## Lo Studio su due dispositivi

Lo stato di un'unità e la sessione di studio, cambiati su un dispositivo, si aggiornano anche sull'altro. Il tempo passato con lo Studio attivo su tutti e due conta una volta sola.

## Scollegare un dispositivo

- Dal dispositivo: **Impostazioni › Info e aggiornamenti › Scollega questo dispositivo**.
- Dal computer, tutti insieme: **Impostazioni › Avanzate › Scollega gli altri dispositivi**.

In entrambi i casi lezioni e impostazioni restano dove sono. Per rientrare inquadra un nuovo QR.

## Stessa rete Wi‑Fi (senza Tailscale)

1. Collega computer e telefono alla stessa rete.
2. Sul computer su cui gira RT premi **Abilita e crea QR**. RT si riavvia da solo per qualche secondo.
3. Se macOS chiede di consentire le connessioni in entrata a RT, rispondi **Consenti**.
4. Inquadra il QR.

Se RT propone due indirizzi, scegli quello che finisce in **.local**: resta valido anche se l'indirizzo numerico cambia. Se non si apre (capita su alcuni Android), usa quello con i numeri.

L'accesso si spegne con **Spegni**, quando esci da RT o quando il computer cambia rete. La volta dopo premi di nuovo **Abilita e crea QR**.

> [!WARNING]
> Sulla stessa rete la connessione non è cifrata. Usala solo su reti private, come la Wi‑Fi di casa o l'hotspot del tuo telefono, mai su reti pubbliche.

## Tailscale (o un'altra VPN)

Tailscale collega i tuoi dispositivi fra loro, ovunque siano, con una connessione cifrata. È un programma a parte, gratuito per uso personale: installalo sul computer e sul telefono e accedi con lo stesso account ([tailscale.com](https://tailscale.com)).

1. Sul computer, nel Terminale (su Windows nel Prompt dei comandi), esegui una volta il comando che RT mostra in fondo al riquadro, con **Copia**. È del tipo `tailscale serve --bg --https=8765 http://127.0.0.1:8765`.
2. In **Indirizzo di RT per l'altro dispositivo** scrivi l'indirizzo Tailscale del computer, per esempio `https://nome-computer.tailnet.ts.net:8765`. Se RT lo trova da solo, è già scritto.
3. Premi **Crea QR di accesso** e inquadralo.

Usa il nome del computer, non l'indirizzo numerico: il certificato di Tailscale vale solo per il nome.

## API di sola lettura (agenti e Open WebUI)

Una chiave per far leggere le lezioni a un agente o a un assistente che gira sul tuo computer, come Open WebUI. Con questa chiave si legge e basta: non si cambia niente.

1. Premi **Crea chiave**.
2. Premi **Copia prompt** e incollalo nell'agente. Il prompt contiene già indirizzo e chiave, e dice all'agente di leggere la specifica OpenAPI per sapere cosa chiedere.

Per collegare un programma a mano bastano la chiave (**Copia**) e l'**URL specifica OpenAPI** mostrato sotto.

- L'API risponde solo dal computer su cui gira RT (127.0.0.1): un agente su un altro dispositivo non può usarla.
- **Rigenera chiave** ne crea una nuova; **Revoca** la cancella. In entrambi i casi la vecchia smette di funzionare e va sostituita negli agenti.

## Se qualcosa non va

- **Il QR non apre RT.** Il link è già stato usato o sono passati 5 minuti: premi **Crea un nuovo QR**.
- **Il telefono mostra la pagina di accesso di RT.** Sono passati 30 giorni o il dispositivo è stato scollegato: crea un nuovo QR sul computer e inquadralo. **Ho un token** serve solo a script e sviluppatori.
- **«Si abilita dal computer su cui gira RT».** Stai guardando le Impostazioni da un altro dispositivo: la rete locale si accende solo dal computer.
- **«Non trovo l'indirizzo di questo computer nella rete».** Il computer non è collegato a una Wi‑Fi o a una rete: collegalo e riprova.
- **«Esci da RT e riaprilo, poi abilita di nuovo la rete locale».** Il riavvio automatico non è riuscito: fai come dice il messaggio.
- **Dal telefono la pagina non si carica, sulla stessa rete.** Prova l'indirizzo con i numeri al posto di quello in .local. Su Mac controlla di aver risposto **Consenti** alla domanda sulle connessioni in entrata.
- **«Questo indirizzo raggiunge solo questo computer».** Hai scritto 127.0.0.1 o localhost: scrivi l'indirizzo Tailscale del computer.
- **«Tailscale Serve non è attivo su questo computer».** Esegui il comando che RT mostra nell'avviso.
- **RT avvisa che l'indirizzo è pubblico su Internet (Tailscale Funnel).** Chiunque abbia il link può raggiungere la pagina di accesso di RT. Esegui il comando che RT mostra per tenerlo solo fra i tuoi dispositivi.
- **Un agente risponde «accessibile solo da 127.0.0.1».** L'agente gira su un altro dispositivo o passa da un proxy: deve girare sul computer di RT.
