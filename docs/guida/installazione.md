# Installazione

Come installare RT su Windows e Mac, aggiornarlo e toglierlo. RT non ha una firma a pagamento di Microsoft o Apple: la prima volta il sistema mostra qualche avviso. Con gli aggiornamenti non ricompaiono.

## Requisiti

| Sistema | Serve | File |
| --- | --- | --- |
| Windows | Windows a 64 bit | `RT-<versione>-windows-x64-setup.exe` |
| Mac | Chip Apple (M1 o successivi), macOS 14 Sonoma o più recente | `RT-<versione>-macos-arm64.dmg` |

I file sono nella pagina [Scarica](https://atturk.github.io/rt/download.html) del sito. Tutte le versioni e le somme di controllo (SHA256SUMS) sono nella [pagina delle release](https://github.com/atturk/rt/releases).

## Windows

1. Scarica il file `.exe`.
2. Se Edge dice che il file **«non viene scaricato di frequente»**, apri il pannello dei download, passa sopra al file, premi **…** e scegli **Mantieni**. Alla domanda successiva premi la freccina accanto a **Elimina** e scegli **Conserva comunque**. «Segnala il file come sicuro» non sblocca niente: manda solo un modulo a Microsoft.
3. Apri il file. Se compare la schermata blu **«PC protetto da Windows»**, premi **Ulteriori informazioni** e poi **Esegui comunque**.
4. Segui l'installazione. Non serve la password di amministratore: RT si installa solo per il tuo utente.

Durante l'installazione puoi accendere due caselle, spente di serie:

- **Crea un'icona sul desktop**.
- **Avvia RT all'accesso a Windows**: RT parte da solo all'accensione e riprende le lavorazioni in sospeso.

RT diventa l'app che apre i file `.rt`, `.rtdb` e `.rtcal` (vedi [Dati e backup](/guida/dati-e-backup)) e compare in **Apri con** per audio, PDF, presentazioni, immagini e ZIP.

## Mac

1. Apri il file `.dmg` e trascina **RT** sulla cartella **Applicazioni**. Apri RT sempre da **Applicazioni**, non dalla finestra del file scaricato.
2. Apri RT. Il Mac dice che non può verificare l'app: premi **Fine**, non **Sposta nel Cestino**.
3. Apri **Impostazioni di Sistema › Privacy e sicurezza** e scorri fino a **Sicurezza**. Accanto alla scritta su RT premi **Apri comunque**, poi conferma con la password del Mac o Touch ID.
4. Alla domanda successiva premi di nuovo **Apri comunque**.

**Apri comunque** compare solo dopo che hai provato ad aprire RT, e solo per un po'. Se non lo trovi, rifai il passo 2.

Gli stessi passi sono nel file **Se RT non si apre**, dentro il `.dmg`, insieme al comando per il Terminale.

RT parte da solo quando accendi il Mac, così le lavorazioni in sospeso ripartono. Per spegnerlo: **Impostazioni › Aspetto e lettura › Avvia RT all'accesso**.

## Primo avvio

RT scarica da solo, uno dopo l'altro, i componenti che gli servono: il motore di trascrizione, il browser per i PDF e il convertitore delle presentazioni. In tutto sono circa 1 GB sul Mac e 1,4 GB su Windows. Intanto puoi usare RT: l'avanzamento è in **Impostazioni › Lavorazione delle lezioni**, riquadro **Componenti di RT**.

Poi parte la configurazione guidata: vedi [Primi passi](/guida/index).

## Aggiornare

Gli aggiornamenti sono in **Impostazioni › Info e aggiornamenti**, sezione **Aggiornamenti**.

RT controlla se c'è una versione nuova quando lo apri, e poi al massimo ogni 6 ore. **Controlla ora** forza il controllo. Quando c'è una novità compare un pallino sull'icona delle **Impostazioni**. RT non scarica e non installa niente senza un tuo clic.

1. Premi **Scarica**. Accanto c'è la dimensione del file. Durante il download puoi continuare a usare RT.
2. RT controlla che il file sia integro («Verifico il pacchetto…»).
3. Premi **Installa e riavvia**. RT si chiude e si riapre con la versione nuova.

Prima di installare RT fa un backup leggero: database e testi delle lezioni, senza audio, immagini e PDF. Tiene gli ultimi 5. Se il backup non riesce, l'aggiornamento non parte. Per tornare a quei dati: **Impostazioni › Avanzate › Ripristina pre-aggiornamento** (vedi [Dati e backup](/guida/dati-e-backup)).

**Beta** riceve anche le versioni di prova prima del rilascio stabile. Sotto il titolo della sezione leggi il canale in uso: «Canale: stabile» o «Canale: beta».

## Disinstallare

| Sistema | Come | Cosa resta |
| --- | --- | --- |
| Windows | **Impostazioni › App › App installate**, poi **…** accanto a RT › **Disinstalla** | Lezioni e impostazioni in `%LOCALAPPDATA%\RT` |
| Mac | Trascina RT da **Applicazioni** nel Cestino | Lezioni e impostazioni in `~/Library/Application Support/RT` |

I dati restano: se reinstalli RT, ritrovi tutto. Per cancellarli, elimina a mano quella cartella.

## Se qualcosa non va

- **Windows: non c'è Esegui comunque e il messaggio parla di Smart App Control.** Windows 11 blocca tutti i programmi senza firma. Si spegne da **Sicurezza di Windows › Controllo app e browser › Impostazioni di Smart App Control**. Su molte versioni di Windows, una volta spento non si riaccende senza reinstallare Windows.
- **«Backup pre-aggiornamento non riuscito… Aggiornamento annullato.»** RT non è riuscito a salvare i dati prima di aggiornarsi. Controlla lo spazio libero sul disco e riprova.
- **Il download dell'aggiornamento si interrompe.** Premi di nuovo **Scarica**: riprende da dove si era fermato.
- **Mac: «RT è danneggiato».** È lo stesso blocco della prima apertura, scritto in un altro modo. Vedi sotto.
- **Mac: l'icona di RT saltella nel Dock ma la finestra non si apre.** Il Mac aspetta ancora il via libera della prima apertura. Chiudi RT con **Cmd-Opzione-Esc › Uscita forzata** e usa il comando qui sotto.

### Per utenti esperti

Sul Mac, se l'avviso «danneggiato» non sparisce o RT resta ferma nel Dock, apri **Terminale** (**Applicazioni › Utility**), incolla questa riga e premi Invio. Poi riapri RT da **Applicazioni**.

```bash
xattr -dr com.apple.quarantine /Applications/RT.app
```
