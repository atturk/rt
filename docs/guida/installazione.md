# Installazione

RT è disponibile per Windows e per Mac. È nuovo e non ha una firma a pagamento di Microsoft o Apple, quindi la prima volta il computer mostra qualche avviso. È normale: segui i passi qui sotto e non lo vedrai più, nemmeno con gli aggiornamenti. Sul [sito di RT](https://atturk.github.io/rt/download.html#installa) trovi gli stessi passi con le finestre disegnate.

## Windows

1. Scarica il file `RT-…-windows-x64-setup.exe` dalla pagina [Scarica](https://atturk.github.io/rt/download.html).
2. Se il browser dice che il file **«non viene scaricato di frequente»**, non vuol dire che sia pericoloso. In Microsoft Edge apri il pannello dei download, passa sopra al file, premi **…** e scegli **Mantieni**. Lascia stare «Segnala il file come sicuro»: manda un modulo a Microsoft, ma non sblocca il file.
3. Edge chiede ancora una volta: premi la freccina accanto a **Elimina** e scegli **Conserva comunque**. Con Google Chrome il messaggio è simile: scegli **Conserva** o **Scarica comunque**.
4. Apri il file. Se compare la schermata blu di Windows SmartScreen, **«PC protetto da Windows»**, premi **Ulteriori informazioni** e poi **Esegui comunque**.
5. Premi **Avanti**, **Installa** e **Fine**. Non serve la password di amministratore. RT si apre da solo e poi lo trovi nel menu Start.

Se il pulsante **Esegui comunque** non c'è e il messaggio parla di **Smart App Control**, Windows 11 sta bloccando tutti i programmi senza firma. Puoi disattivarlo da **Sicurezza di Windows → Controllo app e browser → Impostazioni di Smart App Control**. Su molte versioni di Windows, una volta spento non si riaccende senza reinstallare Windows.

## macOS

Serve un Mac con chip Apple (M1 o successivi) e macOS Sonoma (14) o più recente.

1. Scarica il file `RT-…-macos-arm64.dmg` e aprilo con un doppio clic.
2. Trascina l'icona di **RT** sulla cartella **Applicazioni**. Apri RT sempre da lì, non dalla finestra del file scaricato.
3. Apri RT da **Applicazioni**. Il Mac dice che non può verificare l'app: premi **Fine**, non «Sposta nel cestino».
4. Apri **Impostazioni di Sistema → Privacy e sicurezza** e scorri fino a **Sicurezza**. Accanto alla scritta su RT premi **Apri comunque** e inserisci la password del Mac o usa Touch ID.
5. Il Mac chiede un'ultima volta: premi **Apri comunque**.

Il pulsante **Apri comunque** compare solo dopo che hai provato ad aprire RT, e resta per circa un'ora. Se non lo trovi, rifai il passo 3.

Se il Mac dice che RT **«è danneggiato»**, è lo stesso blocco scritto in un altro modo. Apri l'app **Terminale**, incolla questa riga e premi Invio:

```bash
xattr -dr com.apple.quarantine /Applications/RT.app
```

## Perché questi avvisi

Windows e macOS avvisano per ogni programma che non ha una firma digitale a pagamento o che pochi hanno già scaricato. Il codice di RT è pubblico su [GitHub](https://github.com/atturk/rt) e ogni versione viene costruita lì in automatico. Nella [pagina delle release](https://github.com/atturk/rt/releases/latest) trovi le somme di controllo (SHA256SUMS) per verificare il file.

## Aggiornamenti

RT controlla da solo se ci sono nuove versioni. Prima di aggiornarsi fa un backup leggero dei tuoi dati. Gli aggiornamenti non mostrano più gli avvisi della prima installazione.
