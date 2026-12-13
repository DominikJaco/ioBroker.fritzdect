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


## Geräte über REST abrufen (Testversion)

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

## Adapter Start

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
