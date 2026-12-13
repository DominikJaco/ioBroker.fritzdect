# AHA und REST in 2.7.0-rest.10

AHA bleibt die Voreinstellung. Der REST-Modus ist je Instanz wählbar. Bei einem Fehler wechselt der Adapter weder das Protokoll noch die Zentrale. Zum Zurückwechseln REST in den Instanzeinstellungen deaktivieren. Bestehende Objekte bleiben erhalten. Nur vom anderen Protokoll gepflegte Werte können veralten.

## Abgleich mit einem ioBroker-Objektexport

Der Test verwendete die Kanal- und Datenpunktstruktur zweier Instanzen mit je zehn einzelnen Thermostaten, einer Thermostatgruppe, vier Rollläden und neun Vorlagen. Er verglich alle exportierten Pfade je Instanz mit den Objekten, die der REST-Adapter aus simulierten, verbundenen Geräten mit passenden Schnittstellen und Konfigurationsrechten anlegt. Damit werden die Abbildung von IDs, Datentypen und Schreibrechten geprüft. Die verfügbaren Schnittstellen, Werte und Berechtigungen müssen an der jeweiligen Zentrale separat geprüft werden. Der Export enthält auch Geräte, die im aktuellen Netz fehlen können.

| Prüfung je Instanz | Ergebnis |
| --- | --- |
| Bestehende Kanäle | 26 von 26 mit passender Kanalrolle |
| Bestehende Datenpunkte | 498 |
| Übereinstimmender Pfad, Typ und Schreibrecht | 450, davon 128 schreibbar |
| Davon direkt beim simulierten Abruf befüllt | 448 |
| Davon im Test ohne Wert | 2 – Gruppen-`tist` ohne eigenen Temperaturfühler und `template.lasttemplate` vor dem ersten Aufruf |
| Ohne gleichwertiges REST-Feld im Test | 48, alle nur lesbar |

Die 48 Pfade verteilen sich auf 24 numerische AHA-Kennungen (`id`), 15 Sendezustände (`txbusy`), vier Rollladen-Betriebsarten (`mode`) und fünf Gruppenfelder (`fwversion`, `manufacturer`, `masterdeviceid`, `members`, `synchronized`). Für Automationen, die diese Angaben benötigen, AHA aktiviert lassen. Der Adapter erfindet keine Ersatzwerte.

## Verhalten nach Funktion

| Bereich | REST-Verhalten und Grenzen |
| --- | --- |
| Geräte und Gruppen | Der ioBroker-Pfad folgt der AIN ohne Leerzeichen einschließlich Untereinheiten wie `-1`. Für REST-Anfragen wird die vollständige UID verwendet. `restUid` und `memberUnitUids` sind von den numerischen AHA-Kennungen zu unterscheiden. Neue Geräte erscheinen beim nächsten erfolgreichen Abruf. |
| Thermostate | Neun bisherige Steuerelemente pro Thermostat bzw. Gruppe. `tist` und `celsius` basieren auf der gültigen Temperaturschnittstelle. Keine Berechnung aus Gruppenmitgliedern. Die Solltemperatur kann sich auf die gesamte Gruppe auswirken. Der interne Offset ist bei unterstützten Einzelgeräten über `offsetSet` einstellbar. Der Zeitplan bleibt im Adapter nur lesbar. |
| Rollläden | `blindsopen`, `blindsclose`, `blindsstop`, `level` (0–255) und `levelpercentage` (0–100) bleiben schreibbar. Prozentumrechnung kann runden. `blindAction` zeigt die letzte Bewegung. Der bisherige AHA-Betriebsmodus bleibt unangetastet. Ältere REST-Vorschauen mit der generischen Textrolle und dem Namen `mode` erhalten weiterhin die Bewegungsangabe an diesem Pfad. |
| Vorlagen und Routinen | `toggle` löst die Vorlage aus, `active` schaltet eine Routine. `template.lasttemplate` enthält nach eigenem Auslösen die AIN ohne Leerzeichen. Kein Ereignisprotokoll für extern ausgelöste Vorlagen. |
| Steckdosen und Lampen | Schalten über `state`. Helligkeit und Farben sind von den gemeldeten Schnittstellen abhängig. Die AHA-Schalterbetriebsart `mode` hat keine sichere Zuordnung. |
| Kontakte, Taster und Sensoren | Geschlossene Kontakte gelten als inaktiv. Taster melden den letzten verfügbaren Zeitpunkt. Polling kann schnelle Mehrfachbetätigungen verpassen. Keine Rekonstruktion einer Displayseite. |
| Energie | Leistung in W, Spannung in V, Strom in mA und Energie in Wh. Statistikreihen werden nach Zeitraum zugeordnet. Die AHA-Zeitstempel `datatime*` werden nicht nachgebildet. |
| Diagnose und Skripte | Die Befehle `devices`, `groups`, `templates`, `trigger`, `statistic`, `color` und `rights` liefern REST-Daten als JSON. Skripte mit XML-Auswertung müssen angepasst werden. Manuelles `update` bleibt verfügbar. |

## Prüfen ohne Schalten

Die [Installationshinweise](install.md) beschreiben den lesenden Aufruf mit `--overview`. Vor dem Wechsel die tatsächlich vorhandenen Geräte, `present`, Rechte, verwendete Datenpunkte und Diagnoseformate kontrollieren. Im Quellprojekt überprüft `npm run test:js` die Abbildung mit simulierten Antworten. Die Tests enthalten keine privaten Gerätedaten und senden keine Befehle an das Heimnetz.

Grundlage der REST-Zuordnung sind die FRITZ!-Spezifikationen für [FRITZ!OS 8.2x](https://fritz.support/resources/SmarthomeRestApiFRITZOS82.html) und [FRITZ!OS 8.5x](https://fritz.support/resources/SmarthomeRestApiFRITZOS85.html).
