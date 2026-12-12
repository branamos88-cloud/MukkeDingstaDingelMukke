---
title: Tunee Workbench
sdk: docker
app_port: 7860
---

# MukkeDingstaDingelMukke · lokale Musik-Workbench

Pakete A, B und D: FastAPI, SQLite, Audio-Adapter und eine installierbare deutsche Studio-Oberfläche. Das Projekt ist eine unabhängige Implementierung, kein offizieller Tunee-Dienst. Der Browser benutzt ausschließlich denselben Ursprung wie die Oberfläche.

## Android-App (Galaxy S10 / Android 12)

**Installieren:** [Mukke Studio 0.1.0.apk direkt herunterladen](https://github.com/branamos88-cloud/MukkeDingstaDingelMukke/blob/v0.1.0/release/Mukke-Studio-v0.1.0.apk?raw=true) · [SHA-256 prüfen](https://github.com/branamos88-cloud/MukkeDingstaDingelMukke/blob/v0.1.0/release/SHA256SUMS.txt) · [Release-Notizen und Signaturzertifikat](https://github.com/branamos88-cloud/MukkeDingstaDingelMukke/releases/tag/v0.1.0).

Die signierte APK lässt sich auf Android 10 und neuer direkt installieren; auf dem Galaxy S10 läuft sie ohne Rechner, Android Studio, Browser-Download nach dem Start, Konto oder Server. Android fragt beim Öffnen der heruntergeladenen APK möglicherweise nach **„Unbekannte Apps installieren“** für die jeweilige Download-App. Das ist eine Systemeinstellung für genau diese Quelle. Nach der Installation benötigt Mukke Studio weder Internet- noch Mikrofon- oder pauschale Speicherberechtigungen.

**Offline dabei:** sechs Instrument-Spuren, lokaler Synth, Chat-basierte Regelsteuerung, Lyrics, Audioplayer, Mixer, Tempo und Tonhöhe, Song-Import, MP3/WAV/ZIP/JSON-Export, Storyboard, Video-HUD, GLB-Vorschau sowie ein lokaler Clearance-PDF-**Entwurf**. Der Synth erzeugt Instrumentalklänge und einen synthetischen Vokalklang ohne gesungene Wörter; die App nutzt **keine KI-Modelle** und behauptet keine gesungene Textgenerierung. KI-Engines, Demucs, RVC, MIDI und echtes Mastering bleiben Funktionen der separat betriebenen Gateway-Version.

* Dateien im Systemdialog ausdrücklich auswählen (für vollständig lokale Verarbeitung „Auf diesem Gerät“ verwenden; ein bewusst gewählter Cloud-Dateianbieter kann seinen eigenen Dienst verwenden); Medien werden in die lokale App-Datenbank kopiert. Audio-Exporte und PDFs liegen unter `Downloads/Mukke Studio`.
* Projekte und importierte Aufnahmen verbleiben im privaten App-/WebView-Speicher des Geräts. Dieser ist nicht Ende-zu-Ende-verschlüsselt. **Vor der Deinstallation/Zurücksetzung exportieren**: Sie löscht lokale Projekte. Android-Backups sind aus.
* Beim Update die APK aus dem GitHub-Release über die bestehende Installation installieren; die Versionssignatur bleibt dieselbe.
* [Prüfsummen und öffentliches Signaturzertifikat](https://github.com/branamos88-cloud/MukkeDingstaDingelMukke/tree/v0.1.0/release) sowie der vollständige Quellcode liegen im Versionstag und GitHub-Release. Lizenztexte einschließlich LGPL-3.0 und austauschbarer MP3-Komponente finden sich auch in der App unter **Einstellungen → Lizenzen & Quellcode**.

### Android selbst bauen

Voraussetzungen: Node.js 22, Python 3, Java/JDK 17 oder neuer **mit `keytool`**, GitHub-Zugriff zum geprüften Herunterladen der Android-35-Platform-Werkzeuge. Es werden weder Gradle noch ein vorinstalliertes Android Studio benötigt.

```sh
npm ci
npm run android
npm run test:android
```

`npm run android` erstellt die APK samt Prüfsummen und öffentlichem Zertifikat in `release/`; diese geprüften Dateien sind zugleich direkt aus GitHub herunterladbar. Die Android-API-35-Platform, AOSP-aapt2/zipalign/apksigner/D8 sowie der ECJ-Compiler werden vor Gebrauch per festem Git-Blob bzw. npm-SHA-512 geprüft. Der Release-Schlüssel und ein zufälliges Kennwort bleiben standardmäßig außerhalb des Repositories unter `~/.config/mukke-studio/`. **Diesen privaten Schlüssel und das Kennwort sicher und getrennt sichern**: Eine APK mit einem anderen Schlüssel kann nicht über diese Installation aktualisiert werden. Niemals Keystore/Kennwort veröffentlichen. Für einen eigenen Schlüssel lassen sich `MUKKE_ANDROID_KEYSTORE`, `MUKKE_ANDROID_ALIAS`, `MUKKE_ANDROID_STOREPASS` und optional `MUKKE_ANDROID_KEYPASS` setzen.

Der Chromium-Test deckt die Android-WebView-Oberfläche, Exportdateien, die PDF-Prüfsumme, lokale Speicherung und Offline-Neustart ab; die native Ein-Datei-/Download-Brücke wird dabei über eine **nur im Test verwendete Dateiausgabe** geprüft. **Kein physischer Galaxy-S10- oder Samsung-WebView-Test** wird behauptet.

## Lokaler Start

Voraussetzungen: Python 3.11, Node.js 22 mit npm, `ffmpeg`, `libsndfile1`. Unter Debian sind für den PDF-Export zusätzlich `fonts-dejavu-core` sinnvoll. Alternativ zu einem systemweiten FFmpeg findet das Gateway auch ein installiertes `imageio-ffmpeg`.

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
npm ci --ignore-scripts
npm run build
uvicorn backend.main:app --host 0.0.0.0 --port 7860 --workers 1
```

Port **7860** öffnen. Für Service Worker und Installation auf einem zweiten Gerät wird ein vertrauenswürdiger HTTPS-Ursprung benötigt. Für Desktop-Entwicklung ist auch der lokale Loopback-Ursprung ein sicherer Kontext. Der Build kopiert nur die benötigten JS-, WASM-, Schrift- und Icon-Dateien samt Lizenzen nach `frontend/vendor/`. Kein CDN und keine automatischen Modell-Downloads im Browser.

### Docker / HF Spaces

```sh
docker build -t tunee-workbench .
docker run --rm -p 7860:7860 -v tunee-data:/home/user/studio-data tunee-workbench
```

Das Image läuft als UID 1000. Der Standard-Build enthält **keine Modellgewichte**. `--build-arg INSTALL_AUDIO=true` installiert zusätzlich die großen optionalen Python-Abhängigkeiten, nicht die externen SDKs, CLIs oder Checkpoints. Für Spaces einen **privaten** Docker-Space verwenden und bei persistentem Speicher `STUDIO_DATA_DIR=/data/studio` setzen. Die Transportschicht ist für **einen vertrauenswürdigen Benutzer und einen Gateway-Prozess** gedacht. Das Gateway hat keine eigenen Benutzerkonten. Nicht ungeschützt ins Internet stellen; CORS und Projekt-IDs sind keine Authentifizierung. Ein entfernter Space ist kein lokaler Speicher.

## Was ohne KI funktioniert

* Beim ersten Öffnen berechnet ein Worker **Midnight Drive**, eine editierbare 32-Takt-Partitur für sechs Synthesizer-Spuren. Die Stimme ist ein Formantensynthesizer ohne gesungene Worte. Die Partitur ist ein eigenes Instrument, kein KI-Ergebnis und kein stiller Ersatz für ein fehlendes Modell. Über den Stift neben dem Titel lassen sich Tempo, Tonart, Stil und der titelabhängige Startwert ändern.
* **Studio-Chat:** Der lokale Skripter verarbeitet Genre, BPM, Klang und Folgeanweisungen (z. B. `Mach Track 1 dunkler, gleiche Stimme, 150 BPM, Outro als Intro`). Unterstützte Synth-Profile: Synthwave, House, Drill, Lo-Fi und Ambient. „Schneller“ oder „langsamer“ nutzt das BPM-Fenster des Vorgängers (±4). Ein explizites Tempo hat Vorrang, „Stilbruch“ setzt die Vererbung zurück. Ohne Fast Mode gibt es bei fehlenden Parametern Rückfragen. Das ist kein allgemeines Sprachmodell.
* **Lyrics:** Text eingeben, Struktur-Tags einfügen oder Absätze und Wiederholungen gliedern lassen. Die Silbenzahl ist eine Schätzung. Eine LRC-Datei mit echten `[mm:ss.xx]`-Zeitmarken aktiviert die zeitsynchrone Textanzeige im Mixer. Über den Projektordner gelangt man zum Verlauf und früheren Takes.
* **Stem-Mixer:** Bis zu sechs gleich lange Audiodateien importieren, abspielen, zoomen, stummschalten, solo hören und mischen. Die Leertaste startet und pausiert. Alle Spuren teilen einen Web-Audio-Takt. Tempo und Pitch sind Abspielraten-Regler, keine unabhängige Zeitdehnung. Export: WAV, MP3 (320 kbit/s), einzelne WAV-Spuren, ZIP und TrackSpec-JSON. Der Mixdown übernimmt Pegel/Mute/Solo, nicht die Monitorlautstärke oder die Abspielrate.
* **Storyboard:** Taktgruppen erstellen oder Szenen von Hand bearbeiten. Ein lokales Video steuert den HUD über seine tatsächliche Abspielzeit; ohne Video springen Szenen zur Audioposition. Lip-Sync ist eine Szenenzuordnung, kein gerendertes Video. Die 3D-Galerie lädt selbstständige GLBs per Dateiauswahl oder aus dem Charakterkatalog. Keine externen Mesh-Ressourcen.
* **Clearance:** Das Gateway erstellt ein PDF mit SHA-256 des gewählten Masters. Bei leerem Pfad wird der aktuelle WAV-Mixdown dafür übertragen. Der hashbasierte ISRC im Format `CC-XXX-YY-NNNNN` ist **nur ein Entwurf**: mögliche Kollisionen, keine offizielle Zuteilung, keine Rechteprüfung.

## Speicher und Verarbeitung

`STUDIO_DATA_DIR` (lokal standardmäßig `./media_storage`) enthält `studio.db`, private `voice_profiles/` und den getrennten öffentlichen Medienbaum `media/`. Nur dieser Baum wird als `/media` ausgeliefert. Neue Dateien erhalten serverseitige Namen. Löschungen von Szenen und Many-to-Many-Zuordnungen erfolgen in einer Transaktion. `STUDIO_ORIGINS` erlaubt optional eine kommagetrennte Liste zusätzlicher Ursprünge; standardmäßig nur Same-Origin.

Im Browser speichert IndexedDB `tunee_clone_vault` Projekte, Chat, Lyrics, die `saga_manifest.json` je Projekt, Medien, Peaks, offene Jobs und noch nicht geprüfte Streams. CacheStorage hält die PWA und abgerufene Medien. **Vor dem Löschen der Website-Daten exportieren.** Ein neuer Browser oder Ursprung hat einen eigenen Tresor. Der Browser kann bei Platzmangel Daten verwerfen.

Modellaufträge laufen über `/sw-bridge/generate` und `/sw-bridge/stream/{id}`. Der Service Worker verwendet dieselbe `Idempotency-Key`-ID bei Wiederholung, Background Sync (falls unterstützt) und Wiederaufnahme per Online-Ereignis. SQLite hält die Job-Zustände. Nach einem Prozessabbruch werden nur nicht begonnene Aufträge wieder aufgenommen. Bei unterbrochener Inferenz wird ein Fehler markiert statt unbemerkt doppelt zu rechnen. Der Worker stellt den Stream samt Metadaten zunächst auf `pending`. Das Studio-Fenster prüft per `OfflineAudioContext` Dekodierung, Größe (>10 KiB), Dauer (>5 s), Stille und Hard-Clipping. Erst dann werden Peaks, Blob und Projekt gemeinsam freigegeben. Ohne geöffnetes Fenster erfolgt die Prüfung beim nächsten Öffnen des Projekts.

## Optionale Dienste und Modelle

Konfiguration über Umgebungsvariablen **des Gateway-Prozesses**, danach neu starten. Die Einstellungen zeigen die erkannte Konfiguration, nicht eine Garantie für verfügbare Rechenleistung. Die Gewichte unter Beachtung ihrer jeweiligen Lizenz lokal bereitstellen. `STUDIO_JOB_TIMEOUT` ist standardmäßig 1200 Sekunden (Minimum 300). Modellprozesse laufen einzeln und getrennt vom API-Interpreter.

| Komponente | Einrichtung |
| --- | --- |
| Chat | `VLLM_BASE_URL` explizit auf den eigenen `/v1`-Endpunkt setzen; `ORCHESTRATOR_MODEL`, `VLLM_API_KEY` und `VLLM_GUIDANCE=guided_json`, `structured_outputs` oder `json_schema` je nach Server. `/api/chat/turn` verwendet ansonsten den lokalen vLLM-Standardport 8001. Die UI nutzt den konfigurierten Chat bei Auswahl einer Modell-Engine. Außerhalb von Loopback bittet sie vor der Übertragung des Chatverlaufs um Freigabe. Der lokale Synth bleibt regelbasiert. |
| ACE-Step 1.5 | `ACESTEP_ROOT` mit Checkpoints, optional `ACESTEP_CONFIG` (Standard `acestep-v15-turbo`), `ACESTEP_PYTHON` mit dem installierten 1.5-SDK (`acestep.handler`, `acestep.inference`). |
| HeartMuLa 3B | `HEARTMULA_MODEL_PATH` mit HeartMuLa und HeartCodec, `HEARTMULA_PYTHON` mit `heartlib`. Der Codec läuft explizit mit `torch.float32`. |
| YuE2-3B | `YUE2_GGUF_MODEL` und `AUDIO_CPP_CLI` (Standard `audio-cli`). Benötigt eine kompatible lokale CLI mit `-m`, `--prompt`, `--lyrics` und `-o`. |
| MusicGen Large | `MUSICGEN_MODEL_PATH` mit lokalem Processor und Modell, optional `MUSICGEN_PYTHON` mit PyTorch und Transformers. MusicGen ist instrumental. |
| Demucs v4 | `demucs` plus `DEMUCS_REPO` für ein lokales Modellverzeichnis mit den Gewichten und Modellbeschreibungen. Alternativ `DEMUCS_CLI` auf einen eigenen Offline-Wrapper setzen. `stem_count` 2/4 nutzt `htdemucs`, 6 nutzt `htdemucs_6s`. Das bisherige Feld `six_stems` bleibt gültig. |
| RVC v2 | `RVC_INFER_CLI` auf eine kompatible CLI mit `--model`, `--input`, `--output`, `--f0method`, `--f0up_key` und optional `--index` setzen. **Nur geprüfte** Dateien über eine kommagetrennte Liste `RVC_TRUSTED_SHA256` (jeweils SHA-256 der `.pth` und ggf. `.index`) zulassen. Diese Formate sind nicht sicher für beliebige Uploads. Zustimmung beim Upload und bei Konvertierung ist Pflicht. |
| Basic Pitch / Matchering | `pip install -r requirements-audio.txt` nach Auswahl der passenden Torch-/Torchaudio-Builds. Die MIDI-Analyse benötigt Basic Pitch. Für ein 24-Bit-Master zusätzlich eine Referenz auswählen. |
| Transformers.js | Optional das lokale q8-Modell unter `frontend/models/mixedbread-ai/mxbai-embed-xsmall-v1/` mit Tokenizer, Konfiguration und `onnx/model_quantized.onnx` bereitstellen. Der Worker verwendet WebGPU oder WASM. Ohne Gewichte bleibt die Textsuche nutzbar. |

Für verschiedene SDK-Versionen getrennte Python-Umgebungen und absolute Pfade verwenden. Die `*_PYTHON`-Variablen bezeichnen das ausführbare Python, nicht den Ordner. Weder Serverzugangsdaten noch Checkpoints gehören ins Repository.

### Optionale OpenAPI-Tool-Bindung

`fastclaw-bridge.js` koppelt die lokale, deterministische Auftragssteuerung mit dem Gateway. Es ist kein separater FastClaw-Daemon im Image enthalten. Der Standardadapter verwendet die lokalen Worker. Erst nach expliziter Konfiguration erscheint eine weitere Auswahl im Studio. Die Oberfläche fragt vor jedem externen Tool-Auftrag nach Freigabe.

* `adapter_tunee_mcp`: `mcpo` separat auf demselben Host/Netzwerk-Namespace mit dem Mount `/tunee` für `https://mcp.tunee.ai/mcp` einrichten. `TUNEE_MCPO_OPERATION_ID` muss **exakt** der gewünschten Audio-Operation aus `GET http://127.0.0.1:8000/tunee/openapi.json` entsprechen. `MCPO_API_KEY` wird serverseitig ausschließlich als Bearer an diesen Loopback-Proxy gesendet. Keine Redirects. Der Proxy kann die freigegebenen musikalischen Daten an den konfigurierten MCP-Server weitergeben.
* `adapter_custom_openapi`: `CUSTOM_OPENAPI_BASE_URL`, `CUSTOM_OPENAPI_OPERATION_ID` und ggf. ein **eigener** `CUSTOM_OPENAPI_API_KEY`. Für entfernte Hosts HTTPS verwenden. Niemals den MCPO-Schlüssel als Ersatz verwenden.
* Das Gateway liest das Schema beim ersten Auftrag. Unterstützt werden eindeutige, feste POST-Pfade mit JSON-Body. Die Zuordnung `TUNEE_MCPO_BINDINGS` bzw. `CUSTOM_OPENAPI_BINDINGS` ist ein JSON-Objekt **Tool-Feld → Dispatch-Feld**. Ohne Angabe werden nur identische Feldnamen gebunden. Erlaubt sind `title`, `bpm`, `time_signature`, `structured_lyrics`, `style_prompt_en` und `six_stems`. Bei offenen Pflichtfeldern oder ungültigem Payload wird nicht ausgeführt. Als Antwort sind binäres WAV/MP3/OGG/FLAC oder JSON mit einem Base64-Feld über `TUNEE_MCPO_AUDIO_POINTER` bzw. `CUSTOM_OPENAPI_AUDIO_POINTER` (JSON-Pointer) zulässig. Fremde Ergebnis-URLs werden nicht automatisch aufgerufen.

## Prüfung

```sh
npm test
python verify_e2e.py
```

Die JS-Tests prüfen u. a. Lyrics, Stilregeln, Vererbung, PCM, Mixer und Freigabe des nächsten Jobs. Der Python-Lauf verwendet ein temporäres Verzeichnis, ein ausschließlich dort erzeugtes Messsignal und isolierte HTTP-Vertragstests für die externen Schnittstellen. Er prüft u. a. Schema, ChatML-Hash, Storyboard-Transaktionen, Pfadschutz, Consent, Job-IDs, Neustart, Manifest, SHA-256 und PDF. Mit installiertem FFmpeg prüft er außerdem das echte Resampling und den 320-kbit/s-Remix mit unterschiedlich langen Messsignalen. **Kein Test behauptet eine Inferenz mit nicht vorhandenen Modellgewichten.** Die maschinenlesbaren Verträge stehen unter `/openapi.json` und `/api/chat/schema` bereit.

Optionaler Browsertest am gestarteten Studio: `npm run test:studio` mit installiertem Chrome. Über `CHROME_BIN` lässt sich ein anderes Chromium-Binary, über `STUDIO_URL` der Testursprung wählen. Der Test startet ein frisches Browserprofil, prüft u. a. echte Downloads und lädt das Projekt bei abgeschaltetem Netzwerk in einer mobilen Viewport-Größe neu.
