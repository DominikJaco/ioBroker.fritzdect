![Logo](../../admin/fritzdect_logo.png)
# Installationshinweise

## FritzBox Einstellungen

es muß ein Benutzer sein, der Zugriff auf die Fritzbox und Smarthome hat

# Passwort
möglicherweise kann es Probleme geben:
- Passwort länger als 32 Zeichen
- Verwendung von Sonderzeichen
- Verwendung von erweiterten ASCII
Falls es Probleme gibt, dann eventuell erstmal ein kürzeres und einfaches PW nehmen um grundsätzlich den login-Mechanismus des Adapters zu testen, dann sukzessive erweitern.

## Adapter Einstellungen

* IP mit vorangestellten "http://" eingeben
* Polling Intervall kann beliebig gewählt werden (Voreinstellung 5min=300sec). Dies ist notwendig um Bedienung ausserhalb von ioBroker nachzuführen, da die FritzBox keine automatischen Updates liefert.
* Wird das Polling Intervall auf 0 gesetzt, werden keine zyklischen Abfragen durchgeführt. Updates erfolgen dann ausschließlich auf Abruf (siehe Manuelles Update).


## REST-Modus ab 2.7.0-rest.1

Die Instanz verwendet standardmäßig weiterhin AHA. Der REST-Modus setzt eine Zentrale mit
[Smart Home REST-API](https://fritz.support/resources/SmarthomeRestApiFRITZOS85.html) voraus.
Der Funktionsumfang hängt von FRITZ!OS und den angemeldeten Geräten ab.

### Vor dem Umschalten testen

Im Projektordner mit Node.js ab Version 22 und installierten Abhängigkeiten jeweils die eigene Adresse einsetzen.
Bei einem Gateway mit reiner Kennwortanmeldung den Benutzernamen weglassen.

```bash
node test/rest-live.js http://fritz.box BENUTZERNAME --overview
node test/rest-live.js http://fritz.smartgateway --overview
```

Der Test fragt das Kennwort verdeckt ab. Nach der Anmeldung liest er die Übersicht und bei verbundenen
Thermostaten die Konfiguration. Er sendet keine Gerätebefehle und meldet sich anschließend ab.
Die Tabelle enthält weder Namen noch AINs. Ein fehlender Offset kann auf einen externen Fühler,
fehlende Berechtigungen oder fehlende Unterstützung hinweisen.

Ab Version `2.7.0-rest.2` zeigt `configUID` den Leseversuch für die Thermostatkonfiguration.
Bei einem verbundenen Thermostat mit Leerzeichen in der UID prüft `unitUID` zusätzlich den Einzelabruf
der Einheit. Damit lässt sich erkennen, ob beide Pfade betroffen sind. Der Test sendet keine Schaltbefehle.

Bei HTTP 400 prüft der Adapter für numerische DECT-Kennungen mit Leerzeichen weitere Schreibweisen, außer bei Fehler 3001.
Beispielsweise bedeutet `%20:400 → kompakt:OK`, dass nur der zweite Abruf ohne Leerzeichen erfolgreich war.
Eine Zahl in Klammern ist der Fehlercode der Zentrale. Der Adapter akzeptiert nur Antworten mit der
ursprünglichen UID und prüft die AIN, sofern sie mitgeliefert wird. Er merkt sich eine erfolgreiche
Schreibweise pro Einheit und Pfad für die laufende Instanz. Schreibbefehle werden nur einmal über
den zuvor geprüften Pfad gesendet.

### Zugriff verweigert (3001)

Ab `2.7.0-rest.3` meldet der Adapter fehlende Zugriffsrechte bei der Konfigurationsabfrage gesammelt.
Die Übersicht kann weiterhin Messwerte liefern. Die betroffene Einheit erhält in diesem Durchlauf keine
Schreibfreigabe für `offset`. Ein vorhandener Offset kann veraltet sein. Der Adapter prüft die Berechtigung
bei der nächsten Abfrage automatisch erneut.

Mit diesem Test lassen sich ohne Geräteabfragen die Rechte der aktuellen Sitzung prüfen.

```bash
node test/rest-live.js http://fritz.box BENUTZERNAME --rights
```

Der Test meldet sich an, zeigt nur `HomeAuto`, `BoxAdmin` und `App` an und meldet sich wieder ab.
`1` bedeutet Lesezugriff, `2` Lese- und Schreibzugriff und `–` kein gemeldetes Recht.
Siehe [FRITZ! zur Session-ID](https://fritz.support/resources/HTTP_Session-ID_DE.pdf).
Auch `--overview` zeigt diese Zeile. Fehler 3001 allein sagt nicht, welches Recht für den jeweiligen Aufruf fehlt.
Der Adapter ändert keine Berechtigungen.

### Offset an einem einzelnen Thermostat testen

Ab `2.7.0-rest.4` ist ein interaktiver Schreibtest ohne Installation des Adapters möglich.
Vorher andere Offset-Automatiken für das gewählte Thermostat pausieren.

```bash
node test/rest-live.js http://fritz.box BENUTZERNAME --offset-test
```

1. Nach der verdeckten Kennworteingabe ein erreichbares Thermostat außerhalb einer Gruppe auswählen.
   Die lokale Liste zeigt Namen und die letzten vier Stellen der AIN. Enter bricht ab.
2. Ausgangswert und Testwert prüfen. Ohne internen Offset oder lesbaren Wochenplan endet der Test hier.
3. Nur mit `TEST` bestätigen, wenn der Offset kurzzeitig um 0,5 °C geändert werden darf.
   Das Skript liest die Einstellung von der Zentrale zurück und versucht, den Ausgangswert wiederherzustellen.
   Bei einem zwischenzeitlich erkannten dritten Wert unterbleibt die Rücksetzung.
4. Ergebnis prüfen. Bei Verbindungsverlust, Programmabbruch oder Warnung den Offset und den Wochenplan
   in der Zentrale manuell kontrollieren. Danach die pausierten Automatiken wieder aktivieren.

Der Test verwendet denselben Schreibbefehl wie `offset`. Er vergleicht die wöchentlichen Schaltpunkte
und den Zeitplanmodus im Arbeitsspeicher. Er sendet keinen Zeitplan und legt kein Backup an.
Die Rückmeldung gilt für die Konfiguration der Zentrale. Die Übernahme am Funkgerät wird damit nicht geprüft.

### Pro Instanz aktivieren und zurückwechseln

1. In den Instanzeinstellungen die gewünschte Zentrale und die Zugangsdaten eintragen.
2. **Smart Home REST-API verwenden (Testversion)** aktivieren und speichern.
3. `info.connection` zeigt den letzten erfolgreichen Abruf der Übersicht. Bei einem Gerät zusätzlich
   `present` und bei Temperatursensoren `temperatureState` prüfen. Ein alter Messwert kann bei Verbindungsverlust stehen bleiben.
4. Zum Zurückwechseln den Haken entfernen und speichern. Für AHA ist wie bisher ein Benutzername erforderlich.
   Bestehende Objekte bleiben erhalten. Nur im REST-Modus unterstützte Datenpunkte werden danach nicht mehr aktualisiert.

Jede Instanz spricht nur ihre konfigurierte Zentrale an. Das gilt auch bei identischen AINs im Mesh.
Die Geräte müssen für den Test nicht umgemeldet werden. Bei gruppierten Thermostaten kann sich ein
Sollwertbefehl an ein Mitglied auf die gesamte Gruppe auswirken.

Der Adapter liest beim Start einmal die Übersicht. Das Intervall in Sekunden steuert weitere Abfragen.
Bei `0` bleibt die manuelle Nachricht `update` verfügbar. Je nach Ausstattung folgen einzelne Abrufe
der Konfiguration für Temperaturfühler und der Statistiken für Strommessgeräte. Die Ausschlüsse für
Statistiken, Vorlagen und Routinen gelten auch im REST-Modus. Bei Verbindungsfehlern wechselt der Adapter
weder zu AHA noch zu einer anderen Zentrale. Schreibbefehle werden nach einem Fehler nicht wiederholt.

### REST-Optionen ab 2.7.0-rest.16

Nach Aktivierung von REST erscheinen fünf Optionen in den Instanzeinstellungen.

| Einstellung | Vorgabe | Wirkung |
| --- | --- | --- |
| Erweiterte Geräteeinstellungen | An | Schaltet unterstützte Thermostateinstellungen zum Schreiben frei und zeigt `offsetSensorMode`. |
| Wochenpläne der Thermostate | Aus | Kompakte Tageszeilen oder einzelne Schaltzeiten für Blockly. |
| Erweiterte Zeitinformationen | Aus | Ergänzt `lastInfoTime*`, `lastEventTime`, `boostEndTimeUnix`, `windowOpenEndTimeUnix`, `timer.nextTemperature` und `timer.nextMode`. |
| Verbindungsdiagnose | Aus | Ergänzt `info.lastSuccessfulPoll`, `info.failedPolls`, `info.lastError`, `lastConnectionTime` und `isDeviceSubscribedLocally`. |
| Rohdaten (JSON) | Aus | Zeigt die Übersicht der einzelnen Einheit als `rawUnit`, den Originalplan als `timer.weekly` und den gemeldeten Modus als `timer.mode`. Ohne Editor ist `timer.enabled` hier nur lesbar. Die Daten können Namen und Gerätekennungen enthalten. |

**Beim Update von rest.15** bestehende Skripte von `offsetSet` auf `offset` umstellen. Der Adapter legt `offsetSet` nicht mehr an. Alte Objekte und ihre Historien bleiben erhalten. Abgewählte Zusatzdatenpunkte erhalten keine Aktualisierungen und verlieren ihre Schreibfreigabe. Die zugehörigen Optionen für bestehende Auswertungen wieder einschalten. `info.connection` und die Startmeldungen bleiben aktiv.

### Datenpunkte und Grenzen

Die bisherigen Pfade `DECT_<AIN>`, `template_<AIN>` und `routine_<AIN>` verwenden die AIN ohne Leerzeichen.
Für Anfragen verwendet der Adapter die vollständige UID der jeweiligen Einheit.

| Datenpunkt | Bedeutung im REST-Modus |
| --- | --- |
| `restUid` | Kennung der Einheit, Vorlage oder Routine |
| `isDeviceSubscribedLocally` | Lokale Anmeldung laut Zentrale, sofern gemeldet |
| `lastConnectionTime` | Beginn des aktuellen Verbindungsstatus in Unix-Sekunden |
| `lastInfoTime` | Zeitpunkt der letzten Temperaturmeldung in Unix-Sekunden. Fehlende Zeiten bleiben `null`. |
| `offset` | Bei internem Thermostatfühler von −5 bis +5 °C in 0,5-°C-Schritten einstellbar. Bei externem Fühler nur lesbar. |
| `komfort`, `absenk` | Numerische Vorgaben von 8 bis 28 °C in 0,5-°C-Schritten, sofern die Konfiguration die jeweilige Temperatur liefert. |
| `devicelock` | Lokale Tastensperre des Thermostats |
| `adaptiveHeatingActive` | Adaptives Heizen ein- oder ausschalten |
| `memberUnitUids` | Liste der Gruppenmitglieder als JSON |
| `levelpercentage` und `level` | 0 bis 100 Prozent und umgerechneter Wert von 0 bis 255. Rundungen sind möglich. |

Schreibrechte hängen von der jeweiligen Gerätekonfiguration und der API-Sperre ab. Der Adapter liest die geänderte Thermostateinstellung nach jedem Schreibzugriff zurück.

Das Setzen des Offsets übermittelt nur das Feld `temperatureOffset`. Der Adapter ändert weder den Sensormodus
eines externen Fühlers noch überträgt er Wochenpläne. Er quittiert reguläre Schaltbefehle nach erfolgreicher
REST-Antwort. Die nächste Abfrage liefert den tatsächlichen Gerätestatus.

Die REST-Übersicht liefert keine verlässliche Entsprechung für numerische AHA-IDs, `masterdeviceid`,
`members`, `txbusy`, `synchronized` oder die Zeitstempel `datatime*` der AHA-Statistiken. Solche
Bestandswerte bleiben unverändert und können veralten. Für Skripte, die diese Felder benötigen, AHA
aktiv lassen. Die Diagnoseausgaben im REST-Modus verwenden JSON. Die Vorlage meldet ihre AIN in
`template.lasttemplate` zurück.

### Rückmeldungen nach Schaltbefehlen

Nach erfolgreichem Schalten verwirft der Adapter höchstens eine abweichende erste Rückmeldung innerhalb von fünf Sekunden. Eine schnelle manuelle Gegenänderung kann daher erst mit dem nächsten Abruf sichtbar werden. Für Lampen bekommt `levelpercentage` die Rolle `level.dimmer`. Rollläden behalten `level`. Bei ausgeschalteten oder dauerhaft geöffneten Temperaturvorgaben zeigen `komfort`, `absenk` und `tchange` jeweils `null` an.

### Verbindungsüberwachung

`info.lastSuccessfulPoll` enthält den Zeitpunkt des letzten erfolgreichen REST-Abrufs in Unix-Millisekunden. `info.failedPolls` zählt aufeinanderfolgende fehlgeschlagene Übersichtsabrufe seit dem Start. Fehler einzelner optionaler Abfragen zählen separat. Automatische Abrufe protokollieren den ersten und jeden zehnten Fehlschlag. Nach einer fehlgeschlagenen Anmeldung wartet der Client vor einem neuen Versuch mindestens 1 bis 60 Sekunden mit steigender Wartezeit und beachtet längere Sperren der Zentrale. Der nächste Abruf nach Ablauf der Wartezeit versucht die Anmeldung erneut. Das Polling-Intervall bleibt unverändert. Schreibbefehle werden nie automatisch wiederholt.

### Wochenplan und nächste Änderung

`DECT_<AIN>.timer.nextChange` bleibt ein Zeitstempel in Unix-Sekunden. `endperiod` enthält dieselbe Zeit als lesbares lokales Datum mit Uhrzeit, etwa `14.12.2026 13:00`. `tchange` zeigt den nächsten numerischen Sollwert. Die Angaben stammen aus der Übersicht der Zentrale. Fehlende Zeiten bleiben `null`.

Die folgenden Beispiele beziehen sich auf `DECT_<AIN>.timer`. Der Editor erscheint bei lesbaren Wochenplänen von Thermostaten und Thermostatgruppen. Bei gruppierten Geräten den Plan der Gruppe prüfen. Ein Wechsel der Anzeige in den Instanzeinstellungen ändert den Heizplan auf der Zentrale nicht.

#### Kompakt

Für jeden Tag von `monday` bis `sunday` gibt es eine Zeile. Für Montag beispielsweise `monday.periods` auf `10:00-13:00, 17:30-24:00` setzen. So gilt die Komforttemperatur in zwei Zeiträumen. In den übrigen Stunden gilt die Absenktemperatur. Eine leere Zeile bedeutet einen ganzen Tag mit Absenktemperatur.

#### Einzelne Schaltzeiten für Blockly

1. Für einen zusätzlichen Zeitraum `monday.add` auf `true` setzen. Der Adapter legt einen deaktivierten Platz an. Bei zwei vorhandenen Zeiträumen heißt er `monday.period3`.
2. Beispielsweise `monday.period3.start` auf `14:00` und `monday.period3.end` auf `16:00` setzen.
3. `monday.period3.enabled` auf `true` setzen. Mit `false` bleibt die Nummer zur späteren Wiederverwendung erhalten.
4. Zum Übernehmen `apply` auf `true` setzen und `status` prüfen. Für Blockly und JavaScript normale Steuerbefehle mit `ack=false` verwenden. Bei neu angelegten Plätzen erst auf die Rückmeldung von `add` warten.

#### Speichern und Verwerfen

- `enabled` wählt den Wochenbetrieb (`true`) oder manuellen Betrieb (`false`). Die Änderung gehört zum Entwurf. Beim reinen Moduswechsel sendet der Adapter nur den Modus.
- `apply` prüft die ganze Woche, liest die aktuelle Konfiguration und überträgt ausschließlich die geänderten Zeitplaneinstellungen. Danach liest der Adapter den Plan zur Kontrolle zurück. Die Bestätigung bezieht sich auf die Zentrale.
- `discard` verwirft den Entwurf und liest den Plan neu. Ein Neustart verwirft ebenfalls ungespeicherte Änderungen. Normale Abrufe lassen den Entwurf stehen.
- `status` zeigt `saved` (bestätigt), `pending` (Entwurf), `conflict` (extern geändert) oder `unavailable` (gesperrt oder nicht lesbar). Bei einem Konflikt mit `discard` neu laden. Bei einem Fehler am Taster (`q=65`) die Meldung im Log prüfen. Nach einem Verbindungsabbruch zuerst den tatsächlichen Plan neu lesen.
- In Viertelstunden planen. `24:00` ist nur als Ende zulässig. Zusammenhängende Zeiten desselben Tages als einen Zeitraum eintragen. Zeiten über Mitternacht in zwei Tagesabschnitte teilen. Der Adapter verbindet sie auch am Wochenwechsel. Pro Tag sind höchstens vier Wechsel auf Komfort und vier auf Absenkung zulässig. Ein übernommener Abschnitt vom Vortag kann einen fünften sichtbaren Zeitraum ergeben. Für eine Woche ohne Heizzeiten den vorhandenen Plan über `enabled=false` abschalten.
- Die optionalen Rohdaten `weekly` enthalten die Minuten seit Montag 00 Uhr. Sie bleiben schreibgeschützt. Scheitert die Konfigurationsabfrage für dieselbe UID, kennzeichnet der Adapter die letzten bestätigten Rohdaten mit `q=64`. Zusätzlich `info.connection` und `present` prüfen.

### Temperatur und Betriebsart

`setPointMode` zeigt `temperature`, `on` (MAX), `off` (AUS) oder `unknown`. `setPointCelsius` zeigt nur bei einem numerischen Sollwert eine Temperatur. `tsoll` behält bei MAX und AUS den bisherigen Sollwert für die Rückkehr zur Regelung. `hkrmode` behält 0, 1 und 2 für Regelung, AUS und MAX. `comfortMode`, `reducedMode` und `timer.nextMode` beschreiben die jeweiligen Vorgaben.

`boostEndTimeUnix` und `windowOpenEndTimeUnix` enthalten das gemeldete Ende in Unix-Sekunden. Ohne gültige Endzeit oder bei inaktivem Modus steht dort `null`. Die bisherigen Schalter und Zeitangaben bleiben erhalten. MAX und zeitlich begrenzter Boost lassen sich damit unterscheiden.

### Lampen, Taster und Stromzähler

- Lampen zeigen `colorMode`, `colorPresetId` und `supportedColorModes` (JSON). `unmapped_hue` und `unmapped_saturation` steuern freie Farben unabhängig von der Palette. Auch dimmbare Lampen ohne Farbschnittstelle erhalten die Dimmerrolle.
- Taster erhalten `buttonState` und `lastEventTime` (Unix-Sekunden). Ohne gemeldeten Zeitpunkt steht dort `null`. Die aktuelle Displayseite wird nicht aus einem Tastendruck abgeleitet.
- Für `avmMeter` und `avmMeterFeedIn` unterscheidet `meterDirection` Bezug (`supply`) und Einspeisung (`feedIn`). `lastInfoTimePower`, `lastInfoTimeVoltage`, `lastInfoTimeCurrent` und `lastInfoTimeEnergy` geben je Messgröße die gemeldete Zeit in Unix-Sekunden an. `multimeterState` beschreibt den Zustand der Messschnittstelle.
- Bei einer Smartmeter-Schnittstelle zeigen `smartmeterInterfaceState` und `smartmeterState` (JSON-Liste) den Zustand und die gemeldeten Hinweise. Die Seriennummer des Zählers wird nicht als Datenpunkt angelegt.

### Abgleich mit AHA

Der [Kompatibilitätsbericht](rest-kompatibilitaet.md) beschreibt den Abgleich zweier Instanzen und die Unterschiede nach Gerätetyp. Bei Rollläden zeigt `blindAction` die letzte Bewegung. Ein vorhandener AHA-Datenpunkt `mode` behält seine bisherige Bedeutung.

### Nächste Palettenfarbe

Bei Farblampen mit gemeldeter Farbfunktion und gültiger Palette kann `nearestColor` einen JSON-Text wie `{"hue":359,"saturation":200}` empfangen. Farbton und Sättigung sind ganze Zahlen von 0 bis 359 bzw. 0 bis 255. Der Adapter sucht den nächsten Punkt auf dem Farbkreis mit der Sättigung als Radius. Bei Gleichstand gewinnt die kleinere `presetId`.

Die Bestätigung enthält die ausgewählte `presetId` sowie `hue` und `saturation` als JSON. `colorPalette` zeigt die verfügbaren Einträge der Zentrale. Die Unterstützung einzelner Farben hängt von der Lampe ab. Der Adapter sendet nur die ausgewählte Voreinstellung. Bei fehlender Palette, ungültigen Werten oder gesperrtem Gerät sendet er keinen Farbbefehl. Die bisherigen Farb-Datenpunkte bleiben unabhängig.

### Rollladenalarme über AHA und REST

`blindObstacle` meldet ein Hindernis und `blindOverheat` eine Überhitzung des Motors. `blindAlertActive` zeigt an, ob ein Alarm vorliegt. `blindAlertMask` enthält bei AHA die empfangene Bitmaske und bei REST die Zuordnung der gemeldeten Alarmnamen. 0 bedeutet kein Alarm, 1 Hindernis, 2 Überhitzung und 3 beides. Unbekannte Angaben bleiben `null`. Die Datenpunkte sind nur lesbar. Bei einem offline gemeldeten Gerät zuerst `present` prüfen.

Das bisherige `state` bleibt unverändert. Für die gemeinsame Auswertung beider Alarmarten `blindAlertActive` verwenden. Die Bitbelegung beschreibt die [AHA-Dokumentation](https://fritz.support/resources/AHA-HTTP-Interface.pdf) im Abschnitt zum Alarmsensor.

### Gerätestatus und Schreibfehler ab 2.7.0-rest.13

Nach einem Neustart oder Verbindungsabbruch gleicht der Adapter die gespeicherten Geräte mit der nächsten erfolgreichen Übersicht ab. Fehlende Geräte erhalten `present=false`. Bei einem Ausfall der Übersicht zeigt `info.connection=false` die Störung an. Eigene Namen, individuelle Rollen und Verlaufseinstellungen bleiben beim Abgleich der Datenpunkte erhalten.

Gerätesperren, Verbindungsstatus und gemeldete Farbmodi bestimmen die Schreibrechte. Beim Wechsel zurück zu AHA gibt der Adapter vorübergehend gesperrte gemeinsame Bedienelemente wieder frei. Die REST-Schreibrechte für zusätzliche Thermostateinstellungen, Wochenpläne und `nearestColor` entfallen im AHA-Modus.

Bei aufeinanderfolgenden, noch wartenden `tsoll`-Befehlen für dasselbe Gerät wird nur der letzte ausgeführt. Vorlagenaufrufe bleiben einzeln erhalten. Scheitert ein Befehl, versucht der Adapter den aktuellen Wert zu lesen. Als Ersatz verwendet er den zuletzt bestätigten Wert oder `null`. Taster werden auf `false` zurückgesetzt. `ack=true` beendet die Bearbeitung. **`q=65` signalisiert den Fehler**, auch bei ausgeschaltetem Polling. Der Adapter wiederholt den Schreibversuch nicht.

Bei der Diagnose über `sendTo` liefert `devices` im AHA-Modus die XML-Antwort wie bisher im Feld `error`. Im REST-Modus steht der JSON-Text bei Erfolg in `result`. Skripte sollten das Format passend zum Modus auswerten.

### Boost und Fenster-offen-Dauer ab 2.7.0-rest.14

Der Adapter liest die Minutenwerte für `boostactivetime` und `windowopenactivetime` beim Start auch aus älteren Texteinstellungen als Zahlen ein. Der gültige Bereich reicht von 0 bis 1440 Minuten. Bei fehlenden oder ungültigen Instanzeinstellungen gelten 5 Minuten. Im REST-Modus bleiben gültige bestätigte Werte je Gerät erhalten. Ungültige gespeicherte Werte werden durch die jeweilige Instanzeinstellung ersetzt. Die Umwandlung aktiviert keine Heizfunktion.

### REST-Diagnose ab 2.7.0-rest.15

`info.lastError` zeigt den letzten Fehler des REST-Übersichtsabrufs. Nach einem erfolgreichen Abruf ist der Text leer. Bei einer Anmeldepause zeigt die Meldung die verbleibenden Sekunden zum Zeitpunkt des Abrufs. Während der Wartezeit sendet der Adapter keine weitere Anmeldung.

- `adapter` kennzeichnet die lokale Pause nach einem fehlgeschlagenen Anmeldeversuch. Prüfe den vorherigen Fehler in derselben Meldung.
- `FRITZ!OS BlockTime` gibt die von der Zentrale gemeldete Wartezeit an.
- `HTTP 429 Retry-After` kennzeichnet eine HTTP-Ratenbegrenzung mit einer Wartezeit für die Anmeldung.

Auf Stufe `info` erscheinen Start, Anmeldung mit Sitzungsrechten, erster erfolgreicher Abruf und Wiederherstellung. Der erste automatische Abruffehler erscheint als `error`, jeder zehnte als `warn`. Auf Stufe `debug` erscheinen zusätzlich die einzelnen Abrufe, HTTP-Status, Dauer und Verarbeitungsschritte. Bei einer Sperre die Wartezeit ablaufen lassen und den nächsten automatischen Abruf abwarten.

## Geräte über REST abrufen (Diagnose im AHA-Modus)

1. Die Instanz mit den gespeicherten FRITZ!Box-Zugangsdaten starten und die Anmeldung abwarten.
2. In den Instanzeinstellungen unter **FritzBox Adapter Debuggen** auf **Geräte über REST** klicken.
3. Das Gerät anhand von Name und AIN suchen und den Verbindungsstatus prüfen.

Der Button ruft einmalig die [Geräteliste der Smart Home REST API](https://fritz.support/resources/SmarthomeRestApiFRITZOS85.html)
ab. Er verwendet die laufende Sitzung. Es gibt keinen zusätzlichen Anmeldeversuch, kein periodisches REST-Polling und keine Schreibzugriffe.
Bei abgelaufener Sitzung zuerst die normale Geräteabfrage ausführen. Für HTTPS muss Node.js dem Zertifikat der Box vertrauen.

Die Ausgabe enthält die von der Box gelieferten Felder `UID`, `ain`, `name`, `productName`, `isConnected` und `lastConnectionTime`, soweit vorhanden.
`lastConnectionTime` gibt an, seit wann der aktuelle Verbindungsstatus gilt. Für die letzte Temperaturmeldung gibt es ein separates Feld.
Ein fehlender Wert, `null` oder `0` liefert keinen verwertbaren Zeitpunkt.

### Direkter Test ohne laufenden ioBroker

Im ausgecheckten Projekt mit Node.js ab Version 22 und installierten Abhängigkeiten:

```bash
node test/rest-live.js http://fritz.box BENUTZERNAME
```

Die Adresse und den Benutzernamen anpassen. Das Passwort erst an der verdeckten Eingabe eingeben.
Der Test öffnet eine eigene Sitzung, ruft die Geräteliste einmal ab und versucht anschließend die Abmeldung.
Die Tabelle lässt Gerätenamen und Kennungen weg. Die Zeilennummern gelten nur für diesen Abruf.

### Gateway mit reiner Kennwortanmeldung

Wenn das Gateway nur ein Kennwort abfragt, den Benutzernamen weglassen.
Beispiel für ein Gateway unter der lokalen Beispieladresse 192.168.1.7:

```bash
node test/rest-live.js http://192.168.1.7 --temperatures
```

Der Test sendet genau einen Anmeldeversuch mit leerem Benutzernamen und der berechneten Antwort auf die Anmeldeaufforderung.
Er ändert weder die Gerätezuordnung noch die Mesh-Einstellungen. Ob das Gateway auch die Sensoren der FRITZ!Box
liefert, ist anhand der Geräteliste und der Temperaturausgabe zu prüfen.

### Temperaturmeldungen vergleichen

```bash
node test/rest-live.js http://fritz.box BENUTZERNAME --temperatures
```

Dieser Test liest zusätzlich die [Funktionseinheiten](https://fritz.support/resources/SmarthomeRestApiFRITZOS85.html)
über `GET /api/v0/smarthome/overview/units` aus. Die Tabelle enthält pro Temperatursensor eine Zeile.
Gruppen sind ausgenommen. `celsius`, `state` und `lastInfoTime` stammen aus `interfaces.temperatureInterface`.
`Alter_s` ist die Differenz zwischen der Rechnerzeit beim Abruf und dem gemeldeten Unix-Zeitstempel in Sekunden.
Sind die Uhren unterschiedlich eingestellt, kann der Wert abweichen.

Nach einigen Minuten erneut abrufen. Bei gleicher Sensormenge bleibt die Sortierung nach der internen Gerätefunktion (UID) stabil.
Steigt `lastInfoTime` bei gleichem `celsius`, hat die Box die Meldezeit trotz gleichbleibendem angezeigten Wert aktualisiert.
Ein unveränderter Zeitstempel bei zwei Abrufen allein erlaubt noch keinen Rückschluss auf das Meldeintervall.

## Adapter Start im AHA-Modus

mit dem Start des Adapters wird folgendes getan:
* die FW der Fritzbox wird abgefragt und im log geschrieben (manche Fritzboxen antworten darauf nicht und dies erzeugt ein Fehler).
* die Datenpunkte (Objekte) werden für Devices angelegt
* die Datenpunkte (Objekte) für Gruppen werden angelegt
* die Objekte werden mit Daten versorgt

Die folgenden Objekte werden nur einmalig beim Start geschrieben:
* id
* fwversion
* manufacturer
* productname
* masterdviceid
* members

## Thermostatfunktion

Das Thermostat kann im Automatikmodus betrieben werden (Temperaturregelung) und hierbei wird auf die Solltemperatur geregelt.
Die Solltemperatur kann die Komfortemperatur, die Absenktemperatur oder eine selbst gewählte Temperatur sein.

Zusätzlich kann das Ventil komplett geschlossen werden und die entspricht dem Zustand OFF.
Die andere Richtung kann mit ON auch vorgewählt werden und würde einem BOOST oder Saunamodus entsprechen (nicht vergessen es wieder regeln zu lassen ;-) ).

Diese derzeitig 3 Betriebsarten sind mit 0, 1 oder 2 im Datenpunkt mode vorwählbar.
Bei der Vorwahl von 0-AUTO wird die letzte Solltemperatur angewählt.

### Temperatur mit Offset
Es besteht die Möglichkeit die gemessene Temperatur in der FritzBox zu korrigieren, dazu gibt man die gemessene Temperatur an und es ergibt sich ein Offset. Dieser Offset wird für den Datenpunkt .temp mit berücksichtigt. Hier erhält man also die interne Temperaturmessung.
Die intern im Heizkörperregler benutzte Ist-Temperatur (actualtemp), wird durch den Offset auch verändert. D.h. der HKR regelt intern auf den korrigierten Wert.
Vergleichbar für den Soll-/Istverlaufs ist demnach atualtemp und targettemp.

## Manuelles Update

Es ist möglich, ein manuelles Update anzustoßen, zum Beispiel zwischen den Polling-Intervallen oder wenn das Polling deaktiviert ist.
Dazu senden Sie eine Nachricht mit dem Text "update" und ohne Parameter an die Adapter-Instanz.
Der optionale Callback wird aufgerufen, wenn das Update abgeschlossen ist.

Unten finden Sie ein Beispiel, das zeigt, wie das manuelle Update ausgelöst wird:

```javascript
sendTo('fritzdect.0', 'update', null,
    (e) => {
        if (e["result"]) {
            // Update erfolgreich
        } else {
            console.log(e["error"]);
        }
    }
);
```

## Troubleshooting

Es ist ratsam das log anzuschauen, sofern nicht aussagekräftig oder zu wenig Information ist der debug modus über die Experteneinstellung der Instanz vorzuwählen.
