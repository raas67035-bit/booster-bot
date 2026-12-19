<!-- coderabbit-ai-generated:v1 -->

# Ticket system

## Tecnologie

Il sistema usa **Discord.js** e componenti Discord nativi: menu, moduli e pulsanti mantengono la gestione nel server e rispettano i permessi Discord.
Usa il database PostgreSQL già previsto dal bot, oppure il file di configurazione locale, per conservare configurazioni, ticket, timer e log fra riavvii.

## Architettura e modello dei dati

- Il bot riceve le interazioni, valida utente, ruolo, pannello e configurazione attuale, quindi serializza le modifiche ai ticket per server. Mantieni una sola replica del bot.
- `guilds[server].tickets` contiene pannello, categoria Discord predefinita, ruolo predefinito, profili `support`, `bug`, `partnership`, `other`, domande e relative revisioni, canali di archivio e log, blacklist, limiti e timer.
- `channels[channelId]` contiene creatore, ruolo staff, categoria, numero, risposte, partecipanti, stato, priorità, assegnazione, note riservate, eventi di audit, timestamp, storico delle modifiche osservate, transcript e feedback. I record eliminati restano nello stato per statistiche e audit.
- L'apertura verifica blacklist, ruoli, limite e cooldown; le domande vengono raccolte prima della creazione. Se la configurazione delle domande cambia, il modulo precedente scade. Le aperture simultanee sono serializzate per server.
- I controlli dello staff permettono assegnazione, rilascio, trasferimento, aggiunta e rimozione membri, cambio nome, priorità, categoria, note e stato in attesa. Le note sono mostrate solo tramite risposta privata allo staff.
- Il creatore o lo staff confermano la chiusura, con motivo facoltativo. Il creatore mantiene la lettura e perde la scrittura. Lo staff può riaprire. Un ticket non può essere eliminato finché il transcript non è stato salvato ed è ancora disponibile nell'archivio.
- Il bot prova a salvare il transcript alla chiusura e a inviarlo in DM; se l'archivio è indisponibile, il ticket si chiude con transcript in sospeso e la cancellazione resta bloccata. Riprovare con `,ticket archive` nel ticket chiuso.
- Il timer iniziale chiude dopo 20 minuti senza primo messaggio del creatore. Dopo il primo messaggio non viene riattivato. La chiusura per ulteriore inattività è disattivata per impostazione predefinita; se un amministratore la abilita, il bot avvisa prima di chiudere e controlla la cronologia per recuperare attività durante il riavvio.
- Il feedback viene richiesto in DM con voto 1–5 e commento facoltativo. `,ticket stats` mostra conteggi, tempi medi, categorie e dati per membro dello staff. I messaggi di log riportano azione, autore e orario Discord; l'audit persistente conserva anche i timestamp.

## Installazione e configurazione

1. Installa Node.js 22.12 o superiore, FFmpeg ed esegui `npm ci`. Imposta `TOKEN` e, per la persistenza PostgreSQL, `DATABASE_URL` come descritto nel README. Non inserire credenziali nel codice.
2. Abilita **Server Members Intent** e **Message Content Intent** nel portale Discord. Assegna al bot **Manage Channels**, **View Channel**, **Send Messages**, **Read Message History**, **Attach Files** ed **Embed Links** nei canali interessati.
3. Un utente con **Manage Server** apre `,ticket`, sceglie categoria Discord, ruolo staff e canale del pannello. In **Advanced** configura archivio privato, log, limiti, blacklist e profili; per ciascun profilo imposta ruolo, categoria e fino a cinque domande.
4. Personalizza titolo e descrizione con **Edit panel text**, colore e immagine in **Advanced**, quindi premi **Publish panel**. Ripubblica dopo una modifica all'aspetto. Il pannello precedente diventa inattivo.
5. Per abilitare la chiusura per inattività successiva al primo messaggio, imposta ore e preavviso in **Limits & notifications**. Il valore zero la disattiva. L'archivio deve essere nascosto a @everyone e accessibile soltanto allo staff autorizzato.
6. <!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:ef329615b7acd146eddf8eae4937ff7ed949fa78fb8ff910f0c18c431a29b5eb -->

In alternativa, usa `,ticket config profile <support|bug|partnership|other> <staff|category|questions> <valore>`; le domande sono separate da `|`. Sono disponibili `,ticket config <limit|actioncooldown|blacklist|archive|log|notify|color|image>` e i precedenti comandi di configurazione. Il cooldown delle azioni staff è di due secondi per impostazione predefinita e può essere modificato da 0 a 60 secondi con `,ticket config actioncooldown <secondi>`.

<!-- /coderabbit-ai-generated:v1 -->

## Checklist di verifica

- [ ] Pubblica il pannello e prova tutte e quattro le categorie e le domande, comprese modifiche mentre un modulo è aperto.
- [ ] Verifica pannello precedente inattivo, click simultanei, limite, cooldown e blacklist di utenti e ruoli.
- [ ] Verifica che utente, ruolo staff configurato e bot possano accedere e che @everyone non possa accedere.
- [ ] Verifica claim singolo, rilascio, trasferimento, aggiunta/rimozione membri, nome, priorità, cambio categoria e permessi negati ai non autorizzati.
- [ ] Verifica note visibili soltanto allo staff e stato in attesa con risposta del creatore.
- [ ] Prova chiusura con conferma e motivo, lettura senza scrittura, riapertura e rimozione con transcript già salvato.
- [ ] Rimuovi temporaneamente permessi dell'archivio: il ticket deve segnalare transcript in sospeso e bloccare la cancellazione. Ripristina e usa `,ticket archive`.
- [ ] Verifica transcript, riferimenti, embed, allegati e modifiche osservate; prova DM disabilitati e un archivio non accessibile.
- [ ] Verifica voto, commento, statistiche, log, utente uscito, canale cancellato manualmente e ruolo rimosso.
- [ ] Verifica 20 minuti senza primo messaggio e, separatamente, che un primo messaggio disattivi quel timer; con inattività aggiuntiva attivata verifica preavviso, risposta e riavvio.

## Limiti operativi

Discord permette agli amministratori del server di vedere i canali privati e di cancellarli manualmente. Il bot registra la cancellazione esterna quando riceve l'evento. Le modifiche e i messaggi eliminati mentre il bot è offline o prima della sua installazione non sono recuperabili dalla cronologia Discord; il transcript riporta solo le modifiche osservate. Gli allegati raggiungibili vengono incorporati nel file HTML fino a 5 MiB complessivi; se il download fallisce o supera il limite, il transcript resta in sospeso e la cancellazione è bloccata. I DM possono essere rifiutati da Discord. Per un uso reale verificare le autorizzazioni e i flussi nel server.
