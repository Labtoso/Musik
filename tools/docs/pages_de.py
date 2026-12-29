from lib import *
from diag import flow, N

S, D, A, F, X = 'Server', 'Auf diesem Gerät', 'Nur die App', 'Weiter einrichten', 'Wenn etwas hakt'
REC = 'Empfohlen'

PAGES = [
# ───────────────────────────── Start ─────────────────────────────
('', '', '', 'Start', 'Streyn einrichten, <em>wie es dir passt.</em>', f'''
{lead('Streyn ist eine App auf jedem Gerät. Dazu gehört ein Server, der deine Songs, dein Geschmacksprofil und deine Playlists hält. Such dir aus, wo dieser Server läuft, und folge dem Weg. <b>Etwa zehn Minuten</b>, egal welcher.')}
<h2 id="ways" data-wide>Drei Wege</h2>
<div class="ways">
{way('Server', REC, '', 'Läuft auf einem Heimserver, NAS oder einem PC, der immer an ist. Handy und Computer teilen eine Bibliothek, ein Geschmacksprofil und die Fernsteuerung, auch wenn der Laptop aus ist.', 'Proxmox · Debian · ZimaOS · Docker · Windows', 'install', 'Loslegen', pri=True)}
{way('Auf diesem Gerät', '', '', 'Kein Server zum Einrichten. Die App startet ihren eigenen Server im Hintergrund, solange sie offen ist, und beendet ihn, wenn du sie schließt. Updates kommen mit der App.', 'Android · Windows · Linux · macOS', 'device', 'Loslegen')}
{way('Nur die App', '', '', 'Jemand betreibt schon einen Streyn-Server, du oder ein Freund. App installieren und einmal die Adresse eingeben.', 'Android · iPhone · Windows · Linux · macOS · Browser', 'join', 'Loslegen')}
</div>
<h2 id="how">So hängt alles zusammen</h2>
<p>Der Server hält deine Musik und macht die Arbeit. Jede App spielt von ihm, ein Song, den du am Handy likest, ist also auch am Computer geliked.</p>
{flow([[N('Deine Dateien', 'MP3, FLAC, …'), N('Katalog', 'Namen, Cover'), N('YouTube Music', 'der Ton')],
       [N('Streyn-Server', 'zuhause oder auf dem Gerät|Bibliothek · Mix · Streaming', acc=True)],
       [N('Handy', 'Android, iPhone'), N('Computer', 'Windows, Linux, Mac'), N('Browser', 'Webplayer')]], ['', 'streamt'])}
<p>Die drei Wege unterscheiden sich nur darin, wo der Server läuft. Wechseln kannst du später unter {P('Einstellungen → Konto → Server')}, dein Geschmacksprofil nimmst du per Export mit.</p>
<h2 id="more">Wenn es spielt</h2>
{lks(
  lk('spotify', 'Spotify verbinden und Playlists importieren', 'Jeder Song ganz, Namen und Cover aus dem Katalog.'),
  lk('away', 'Unterwegs hören', 'Deinen Server von überall erreichen, mit Tailscale direkt in den Apps.'),
  lk('public', 'Mit Freunden teilen', 'Öffentliche Links und Einladungen, sie brauchen keine App.'),
  lk('update', 'Updates und Sicherungen', 'Ein Knopf in der App, und wie du eine Kopie zurückholst.'),
  lk('connection', 'Etwas geht nicht?', 'Die häufigen Probleme und wie du sie löst.'),
)}
'''),

# ───────────────────────────── Server ─────────────────────────────
('install', S, REC, 'Server installieren', None, f'''
{lead('Such dein System aus und führ <b>einen Befehl</b> aus. Wenn du ihn später nochmal ausführst, aktualisiert er den Server. Musik und Einstellungen bleiben.')}
{facts(('Dauer', 'etwa 5 Min.'), ('Braucht', '2 Kerne · 2 GB RAM · 8 GB Platte'), ('Danach', 'die Apps'))}
<h2 id="system">Dein System</h2>
{tabs([
  ('Proxmox', f'''<p>Auf dem Proxmox-Host: den Knoten anklicken, <b>Shell</b> öffnen und einfügen:</p>
{pre(PX, 'root@pve')}
<p>Er legt einen kleinen Debian-Container an, fragt drei Dinge und zeigt am Ende die Adresse:</p>
<ul><li>einen <b>Musikordner</b> auf dem Host, oder keinen und du lädst Songs in der App hoch,</li><li>ob du <b>Tailscale</b> zum Hören unterwegs willst (geht auch später),</li><li>mit Tailscale und eingeschaltetem HTTPS, ob <b>öffentliche Links</b> für alle gehen sollen.</li></ul>
{note('Empfohlen', 'Proxmox ist der einfachste Weg. Sicherungen und Updates des ganzen Containers gehen mit einem Klick. Alle Optionen: <a href="#/proxmox">Proxmox im Detail</a>.')}'''),
  ('Debian / Ubuntu', f'''<p>Auf dem Rechner, auf dem Streyn laufen soll:</p>
{pre(DEB, 'Terminal')}
<p>Installiert den Dienst <code>streyn</code>, die Daten liegen in <code>/var/lib/streyn</code>, der Musikordner ist <code>/srv/streyn</code>. Optionen kommen hinter <code>bash -s --</code>:</p>
{pre(f'curl -fsSL {RAW}/install.sh | sudo bash -s -- --music /mnt/music --port 8484 --tailscale', 'Terminal')}
{table(['Option', 'Bedeutung'], [
  ['<code>--music ORDNER</code>', 'Dein Musikordner'], ['<code>--port N</code>', 'Port des Servers (8484)'],
  ['<code>--tailscale</code> / <code>--no-tailscale</code>', 'Tailscale für unterwegs einrichten, oder nicht fragen'],
  ['<code>--ts-authkey KEY</code>', 'Ohne Link bei Tailscale anmelden'],
  ['<code>--public</code> / <code>--no-public</code>', 'Öffentliche Links für alle (braucht Tailscale)'],
  ['<code>--version vX.Y.Z</code>', 'Eine bestimmte Version statt der neuesten'],
])}'''),
  ('ZimaOS / CasaOS', f'''<p>Im Terminal von ZimaOS oder CasaOS:</p>
{pre(ZIMA, 'Terminal')}
<p>Streyn erscheint als App auf dem Dashboard. Songs kommen nach <code>Media/Music</code>. Die App holt bei jedem Start den neuesten Server, ein Neustart ist also das Update.</p>
<p>Oder <a href="https://github.com/Labtoso/Musik/blob/main/deploy/zimaos.yml">zimaos.yml</a> im App Store unter <b>Install a customized app → Import</b> einfügen.</p>'''),
  ('Docker', f'''<p>Auf einem Rechner mit Docker und Git:</p>
{pre(DOCK, 'Terminal')}
<p>Musik kommt nach <code>music/</code>, die Daten nach <code>data/</code> neben <code>docker-compose.yml</code>. Der Server hört auf Port 8484.</p>'''),
  ('Windows', f'''<p>In der PowerShell, im Ordner, in dem der Server liegen soll:</p>
{pre(WIN, 'PowerShell')}
<p>Holt immer den neuesten Server, nochmal ausführen ist also das Update. Er spielt deinen Ordner <b>Musik</b>. Für einen anderen Ordner <code>MUSIC_DIRS=D:\\Musik</code> in eine <code>.env</code> neben die exe schreiben. Der Server läuft, solange sein Fenster offen ist.</p>'''),
], 'sys')}
<h2 id="check">Was du sehen solltest</h2>
<p>Am Ende zeigt der Installer die Adresse deines Servers. Unter Proxmox sieht das so aus:</p>
{pre('Streyn 2.13.0 installed in new container 105.\nWeb app: http://192.168.1.50:8484\nServer address (app): http://192.168.1.50:8484', 'Ausgabe')}
<p>Debian zeigt <code>Open: http://…</code>, ZimaOS <code>Streyn: http://…</code>. Bei Docker und Windows ist die Adresse die IP des Rechners mit Port 8484. Öffne sie im Browser. Erscheint die Seite zum Registrieren, läuft der Server. Schreib dir die Adresse auf, die Apps brauchen sie einmal.</p>
{note('Keine Seite?', 'Die Adresse öffnet sich nicht oder es kam keine Adresse: siehe <a href="#/connection">Verbindung</a>.', warn=True)}
'''),

('apps', S, REC, 'Apps holen', None, f'''
{lead('Lade Streyn für deine Geräte und <b>gib einmal die Server-Adresse ein</b>. Im Browser geht es ganz ohne Download.')}
{facts(('Dauer', 'etwa 2 Min.'), ('Geräte', 'Android · iPhone · Windows · Linux · macOS · Browser'))}
<h2 id="downloads">Downloads</h2>
{table(['Gerät', 'Datei', 'So geht’s'], [
  ['Android', '<code>Streyn.apk</code>', 'Öffnen und Installationen aus dieser Quelle erlauben. Spielt im Hintergrund mit Steuerung auf dem Sperrbildschirm, Android Auto und Sprachassistenten.'],
  ['Windows', '<code>Streyn.exe</code>', 'Setup starten. Es installiert für deinen Benutzer, ohne Admin-Rechte, und startet Streyn.'],
  ['Linux', '<code>Streyn.AppImage</code>', 'Ausführbar machen und starten, siehe unten.'],
  ['Mac', '<code>Streyn-macOS.dmg</code>', 'Für Macs mit M-Chip. Streyn in den Ordner Programme ziehen, siehe unten.'],
  ['iPhone, iPad', '<code>Streyn.ipa</code>', 'Mit AltStore, SideStore oder Sideloadly installieren, siehe unten.'],
  ['Browser', '–', 'Die Server-Adresse öffnen, oder <b>Webplayer</b> auf der Website.'],
])}
<p>Alle Dateien liegen auf <a href="../#download">musik.labtoso.de</a> und im <a href="{REL}">neuesten Release</a>. Alle Apps haben dieselbe Versionsnummer.</p>
<h2 id="connect">App verbinden</h2>
{steps(
  step('Adresse eingeben', 'Die App fragt beim ersten Start danach, zum Beispiel <code>192.168.1.50:8484</code>. Das <code>http://</code> kannst du weglassen.'),
  step('Anmelden', 'Mit dem Konto, das du beim <a href="#/first">ersten Start</a> anlegst, oder leg es gleich hier an.'),
  step('Fertig', f'Die Adresse ist gespeichert. Ändern kannst du sie in den Apps unter {P("Einstellungen → Konto → Server")}.'),
)}
<h2 id="linux">Linux</h2>
{pre('chmod +x Streyn.AppImage && ./Streyn.AppImage', 'Terminal')}
<h2 id="apple">Mac</h2>
{steps(
  step('Installieren', '<code>Streyn-macOS.dmg</code> öffnen und Streyn in den Ordner <b>Programme</b> ziehen.'),
  step('Ersten Start erlauben', f'Streyn kommt nicht aus dem App Store, deshalb hält macOS den ersten Start an. {P("Systemeinstellungen → Datenschutz &amp; Sicherheit")} öffnen, nach unten scrollen und <b>Trotzdem öffnen</b> klicken. Danach startet es normal.'),
  step('Updates', f'Kommen direkt aus der App unter {P("Einstellungen → Updates")}.'),
)}
<p>Ohne den Klick geht dasselbe im Terminal:</p>
{pre('xattr -dr com.apple.quarantine /Applications/Streyn.app', 'Terminal')}
<h2 id="iphone">iPhone und iPad</h2>
<p>Apps außerhalb des App Stores installiert ein Sideload-Tool. Es signiert Streyn mit deiner Apple-ID.</p>
{steps(
  step('Sideload-Tool holen', '<a href="https://altstore.io">AltStore</a> oder <a href="https://sidestore.io">SideStore</a> (aktualisieren von selbst), oder <a href="https://sideloadly.io">Sideloadly</a> am Computer.'),
  step('Streyn-Quelle hinzufügen', 'In AltStore oder SideStore <code>https://musik.labtoso.de/altstore.json</code> als Quelle hinzufügen und Streyn installieren. Mit Sideloadly stattdessen <code>Streyn.ipa</code> öffnen.'),
  step('App vertrauen', f'Beim ersten Mal: {P("Einstellungen → Allgemein → VPN und Geräteverwaltung")}, deine Apple-ID, <b>Vertrauen</b>. Ab iOS 16 zusätzlich {P("Einstellungen → Datenschutz &amp; Sicherheit → Entwicklermodus")} einschalten.'),
)}
{note('Kostenlose Apple-ID', 'Mit einer kostenlosen Apple-ID läuft eine per Sideload installierte App 7 Tage. AltStore und SideStore verlängern sie im Hintergrund.')}
<h2 id="windows-files">Wo Windows alles ablegt</h2>
<p>Programm und Einstellungen liegen in <code>%APPDATA%\\Streyn</code>, Offline-Songs, Anmeldung und Cache in <code>%LOCALAPPDATA%\\Streyn</code>. Entfernen unter {P("Einstellungen → Apps → Installierte Apps")}.</p>
'''),

('first', S, REC, 'Erster Start', None, f'''
{lead('Konto anlegen, kurz einrichten und Musik dazugeben. Dann auf Play.')}
{facts(('Dauer', 'etwa 3 Min.'), ('Gilt für', 'Server und auf diesem Gerät'))}
<h2 id="steps">Vier Schritte</h2>
{steps(
  step('Erstes Konto anlegen', 'Die Server-Adresse im Browser oder in einer App öffnen. Das erste Konto ist der <b>Admin</b>: Es kann den Server aktualisieren und Leute einladen.'),
  step('Einrichtung durchgehen', f'Sprache, Aussehen, Musik und Künstler, die du magst, Klang, und am Computer, ob Discord zeigen darf, was du hörst. Jeder Schritt lässt sich überspringen. Jederzeit wieder unter {P("Einstellungen → Allgemein → Einrichtung")}.'),
  step('Musik dazugeben', f'Songs in den Musikordner kopieren, über den <b>Plus</b>-Knopf und <b>Eigene Musik hinzufügen</b>, oder Dateien ins Fenster ziehen. Der Ordner wird alle 30 Minuten gelesen, sofort mit {P("Einstellungen → Bibliothek → Bibliothek neu einlesen")} (Admin).'),
  step('Abspielen', 'Auf der Startseite <b>Mix für dich</b> starten. Streyn lernt daraus, was du zu Ende hörst, überspringst oder likest.'),
)}
{shot('x-welcome.webp', 'Der erste Schritt der Einrichtung', 'Die Einrichtung nach der ersten Anmeldung')}
<h2 id="formats">Welche Musik es liest</h2>
<p>MP3, FLAC, M4A, AAC, OGG, Opus, WAV und WebM. Titel, Künstler und Album kommen aus den Tags der Datei, das Cover aus der Datei oder aus einer <code>cover.jpg</code> oder <code>folder.jpg</code> daneben.</p>
<h2 id="folder">Wo der Musikordner liegt</h2>
{table(['System', 'Musikordner'], [
  ['Proxmox, Debian', '<code>/srv/streyn</code>, oder dein Host-Ordner aus <code>MUSIC_HOST_DIR</code>'],
  ['ZimaOS, CasaOS', '<code>Media/Music</code>'],
  ['Docker', '<code>music/</code> neben <code>docker-compose.yml</code>'],
  ['Windows-Server', 'dein Ordner <b>Musik</b>, oder <code>MUSIC_DIRS</code>'],
  ['Auf diesem Gerät', 'dein Ordner <b>Musik</b> am Computer, Uploads unter Android'],
])}
{note('Weiter', 'Willst du jeden Song, nicht nur deine Dateien? <a href="#/spotify">Spotify verbinden</a>. Unterwegs hören? <a href="#/away">Unterwegs</a>.')}
'''),

# ───────────────────────────── auf diesem Gerät ─────────────────────────────
('device', D, '', 'Auf diesem Gerät starten', None, f'''
{lead('Kein Heimserver nötig. Die App startet <b>ihren eigenen Server im Hintergrund</b>, solange sie offen ist, und beendet ihn, wenn du die App ganz schließt.')}
{facts(('Dauer', 'etwa 2 Min.'), ('Geräte', 'Android · Windows · Linux · macOS'))}
<h2 id="start">Starten</h2>
{steps(
  step('App installieren', 'Streyn für dein Gerät aus den <a href="#/apps">Downloads</a> holen.'),
  step('Auf diesem Gerät starten wählen', 'Beim ersten Start fragt die App nach einer Server-Adresse. Darunter <b>Auf diesem Gerät starten</b> drücken.'),
  step('Kurz warten', 'Der Bildschirm zeigt <b>Lokaler Server startet</b>. Beim ersten Mal dauert es etwas länger, danach geht es schnell.'),
  step('Konto anlegen', 'Name und Passwort, dann die <a href="#/first">Einrichtung</a>. Ab dann öffnet die App direkt deine Musik.'),
)}
<h2 id="how">Wie es sich verhält</h2>
<ul>
  <li>Der Server hört nur auf diesem Gerät (<code>127.0.0.1</code>). Nichts im Netzwerk oder im Internet erreicht ihn.</li>
  <li>Er läuft, solange die App offen ist, und endet, wenn du sie ganz schließt. Musik im Hintergrund hält ihn unter Android am Laufen.</li>
  <li>Er wird mit der App aktualisiert, unter {P("Einstellungen → Updates")}.</li>
  <li>Nur diese App kann das Konto anlegen. Ein anderes Programm auf dem Gerät kann ihn nicht übernehmen.</li>
</ul>
<h2 id="music">Deine Musik</h2>
<p>Unter Windows, Linux und Mac liest Streyn deinen Ordner <b>Musik</b>. Unter Android über den <b>Plus</b>-Knopf und <b>Eigene Musik hinzufügen</b>. Songs aus dem Katalog und importierte Playlists spielen wie mit einem Server.</p>
{table(['Gerät', 'Wo der lokale Server seine Daten ablegt'], [
  ['Windows', '<code>%LOCALAPPDATA%\\Streyn\\Server</code>'],
  ['Linux, Mac', '<code>Server</code> neben dem Offline-Speicher der App'],
  ['Android', 'in der App, weg beim Deinstallieren'],
])}
<h2 id="limits">Was es nicht kann</h2>
<p>Ein lokaler Server gehört zu einem Gerät. Handy und Computer teilen keine Bibliothek, es gibt kein Hören unterwegs, keine öffentlichen Links und keine Fernsteuerung zwischen Geräten. Das iPhone hat keinen lokalen Modus.</p>
{note('Zu klein geworden?', f'Einen <a href="#/install">Server</a> einrichten, dein Geschmacksprofil unter {P("Einstellungen → Geschmack &amp; Mix → Algorithmus exportieren")} sichern, auf dem Server importieren und unter {P("Einstellungen → Konto → Server")} wechseln.')}
'''),

# ───────────────────────────── nur die App ─────────────────────────────
('join', A, '', 'Einem Server beitreten', None, f'''
{lead('Jemand betreibt Streyn schon, du oder ein Freund. Du brauchst nur die App, die <b>Server-Adresse</b> und ein Konto.')}
{facts(('Dauer', 'etwa 2 Min.'), ('Geräte', 'Android · iPhone · Windows · Linux · macOS · Browser'))}
<h2 id="steps">Drei Schritte</h2>
{steps(
  step('Konto bekommen', 'Der Admin des Servers erstellt einen <b>Einladungslink</b>. Öffnen, Namen und Passwort wählen. Der Link gilt einmal und 7 Tage.'),
  step('App installieren', 'Aus den <a href="#/apps">Downloads</a>. Oder einfach den Browser nehmen.'),
  step('Adresse eingeben und anmelden', 'Zum Beispiel <code>192.168.1.50:8484</code>, oder die Tailscale-Adresse vom Admin. Später änderst du sie in der App unter ' + P('Einstellungen → Konto → Server') + '.'),
)}
<h2 id="admin">Für den Admin</h2>
{table(['Einladen', 'Wo'], [
  ['Ein normales Konto', P('Einstellungen → Nutzer → Einladungslink')],
  ['Jemand, der eine Playlist bearbeitet', 'In der Playlist: <b>Teilen → Als Mitwirkenden einladen</b>'],
  ['Jemand, der nur mithört', 'In der Playlist: <b>Teilen → Als Zuhörer einladen</b>'],
])}
<p>Freunde außerhalb deines Zuhauses erreichen den Server über <a href="#/away">Tailscale</a>. Für einen einzelnen Song oder eine Playlist brauchen sie gar kein Konto: schick einen <a href="#/public">öffentlichen Link</a>.</p>
'''),

# ───────────────────────────── weiter ─────────────────────────────
('proxmox', F, '', 'Proxmox im Detail', None, f'''
{lead('Der Installer fragt nur, was er braucht. Mit Optionen legst du alles vorher fest, zum Beispiel einen Musikordner auf deinem NAS.')}
<h2 id="options">Optionen</h2>
<p>Vor den Befehl schreiben. Die letzte Spalte sagt, was noch zählt, wenn der Installer nochmal über einen bestehenden Container läuft.</p>
{pre('MUSIC_HOST_DIR=/mnt/pve/nas/music ' + PX, 'root@pve')}
{table(['Option', 'Bedeutung', 'Bestehender Container'], [
  ['<code>MUSIC_HOST_DIR</code>', 'Host-Ordner mit deiner Musik, nur lesend unter <code>/srv/streyn/library</code>', 'nein'],
  ['<code>CTID</code>', 'Container-Nummer, sonst die nächste freie', 'nein'],
  ['<code>CT_CORES</code> <code>CT_DISK</code>', 'Kerne, Platte in GB (2 · 8)', 'nein'],
  ['<code>CT_RAM</code> <code>CT_SWAP</code>', 'RAM und Swap in MB (2048 · 2048)', 'nur erhöhen'],
  ['<code>CT_BRIDGE</code> <code>CT_STORAGE</code>', 'Netzwerk-Bridge (<code>vmbr0</code>) und Speicher', 'nein'],
  ['<code>TAILSCALE=1</code> / <code>0</code>', 'Tailscale an oder aus, ohne zu fragen', 'ja'],
  ['<code>TS_AUTHKEY</code>', 'Tailscale-Schlüssel, damit du keinen Link öffnen musst', 'ja'],
  ['<code>PUBLIC=1</code> / <code>0</code>', 'Öffentliche Links an oder aus', 'ja'],
])}
<h2 id="commands">Auf dem Host</h2>
<p>Ersetze <code>ID</code> durch die Container-Nummer, die der Installer gezeigt hat.</p>
{table(['Was', 'Befehl'], [
  ['Protokoll', '<code>pct exec ID -- journalctl -u streyn -f</code>'],
  ['Einstellungen', '<code>pct exec ID -- nano /etc/streyn.env</code>'],
  ['Neustart', '<code>pct exec ID -- systemctl restart streyn</code>'],
  ['Adresse und Version', 'Container → <b>Übersicht → Notizen</b> in der Proxmox-Oberfläche'],
])}
<h2 id="nas">Musik von einem NAS</h2>
<p>Die Freigabe zuerst auf dem Proxmox-Host einbinden, zum Beispiel als Speicher unter <code>/mnt/pve/…</code>. Für einen neuen Container diesen Pfad als <code>MUSIC_HOST_DIR</code> angeben. Im Container erscheint er als <code>/srv/streyn/library</code>, nur lesend. Bei einem Container, den es schon gibt, von Hand einhängen und neu starten:</p>
{pre('pct set ID -mp0 /mnt/pve/nas/music,mp=/srv/streyn/library,ro=1\npct reboot ID', 'root@pve')}
'''),

('spotify', F, '', 'Spotify und Importe', None, f'''
{lead('Suche und Katalog gehen ohne Anmeldung. Mit verbundenem Spotify kommen zusätzlich <b>deine eigenen Spotify-Playlists</b> dazu. Der Ton kommt immer vom offiziellen Upload auf YouTube Music.')}
{flow([[N('Spotify', 'Titel, Künstler, Cover')], [N('Dein Server', 'findet den offiziellen|Upload auf YouTube Music', acc=True)], [N('Deine App', 'spielt den ganzen Song')]], ['Metadaten', 'Stream'])}
<h2 id="connect">Spotify verbinden</h2>
{steps(
  step('Spotify-App anlegen', 'Auf <a href="https://developer.spotify.com/dashboard">developer.spotify.com</a> eine App anlegen und <b>Web API</b> anhaken.'),
  step('Redirect-URI eintragen', 'Genau diese Adresse:' + pre('https://musik.labtoso.de/spotify.html', 'Redirect-URI')),
  step('Dich als Nutzer eintragen', 'Unter <b>User Management</b> der Spotify-App das Spotify-Konto hinzufügen, das du nutzen willst.'),
  step('In Streyn verbinden', f'{P("Einstellungen → Quellen → Quellen verwalten")}, die Client-ID einfügen und <b>Spotify verbinden</b> drücken. Die Verbindung liegt auf dem Server, für alle deine Apps.'),
)}
{note('Grenzen', 'Seit Februar 2026 braucht der Besitzer der Entwickler-App Premium, höchstens 5 Nutzer sind erlaubt, und Spotify gibt nur die Songs deiner eigenen oder gemeinsamen Playlists heraus. Andere Playlists zuerst in deine Bibliothek kopieren, oder eine Exportify-CSV importieren.', warn=True)}
<h2 id="import">Playlists importieren</h2>
<p>{P("Einstellungen → Quellen → Importieren")}: Link einfügen oder Datei wählen. Songs, die du hast, spielen aus deiner Bibliothek, der Rest über die Quelle. Importierte Songs spielen auch weiter, wenn ihre Quelle später aus ist.</p>
{table(['Quelle', 'Was du importieren kannst'], [
  ['Spotify', 'Deine Playlists, Lieblingssongs, Alben'],
  ['YouTube, YouTube Music', 'Playlist-Link'],
  ['SoundCloud', 'Playlist- oder Track-Link'],
  ['Deezer', 'Playlist- oder Album-Link'],
  ['Datei', 'CSV (zum Beispiel Exportify), M3U, TXT'],
])}
<h2 id="youtube-key">YouTube-Schlüssel</h2>
<p>Freiwillig. Mit einem Schlüssel für die YouTube Data API v3 aus der Google Cloud, eingetragen unter {P("Einstellungen → Quellen")}, laufen Importe schneller und die YouTube-Suche ist da. Ohne geht trotzdem alles.</p>
'''),

('away', F, '', 'Unterwegs', None, f'''
{lead('Zuhause erreichen die Apps deinen Server über das WLAN. Mit Tailscale erreichen sie ihn <b>von überall</b>, ohne Portfreigabe und ohne etwas ins Internet zu öffnen.')}
{flow([[N('Zuhause', 'Handy im WLAN'), N('Unterwegs', 'mobile Daten, anderes WLAN')],
       [N('Dein Router', 'Heimnetz'), N('Tailscale', 'privat, verschlüsselt')],
       [N('Streyn-Server', 'derselbe Server|dieselbe Musik', acc=True)]], pairs={0: [(0, 0, ''), (1, 1, 'acc dash')], 1: [(0, 0, ''), (1, 0, 'acc dash')]})}
<h2 id="server">Auf Proxmox oder Debian</h2>
{steps(
  step('Installer nochmal ausführen', '<b>2) With Tailscale</b> wählen. Deine Daten bleiben.'),
  step('Anmelden', 'Den angezeigten Link öffnen und bei Tailscale anmelden (kostenlos).'),
  step('HTTPS einschalten, wenn gefragt', 'Auf <a href="https://login.tailscale.com/admin/dns">login.tailscale.com/admin/dns</a> <b>Enable HTTPS</b> klicken, dann im Installer Enter drücken.'),
  step('Streyn einmal zuhause öffnen', 'Ab dann wechselt die App unterwegs von selbst auf die Tailscale-Adresse.'),
)}
<p>Die Adresse steht unter {P("Einstellungen → Unterwegs")}.</p>
<h3 id="authkey">Ohne Link öffnen</h3>
<p>In der Tailscale-Verwaltung unter <b>Settings → Keys</b> einen Auth-Key anlegen, dann:</p>
{pre('read -rsp "Tailscale auth key: " key; echo\nTAILSCALE=1 TS_AUTHKEY="$key" ' + PX + '\nunset key', 'root@pve')}
<h2 id="built-in">In den Apps eingebaut</h2>
<p>Streyn für Android, Windows, Linux und Mac hat eine eigene Tailscale-Verbindung. Der Server braucht dafür zuerst Tailscale, eingerichtet wie auf dieser Seite (<a href="#/away/server">Proxmox und Debian</a>, <a href="#/away/other">Docker und Windows</a>). Keine Tailscale-App, kein VPN-Profil, keine Admin-Rechte, und andere VPNs laufen weiter. Erreichen weder die Heimadresse noch eine Tailscale-App den Server, verbindet sich die App von selbst und baut die Verbindung neu auf, wenn sie nicht mehr antwortet.</p>
{steps(
  step('OAuth-Client anlegen', 'In der Tailscale-Verwaltung unter <a href="https://login.tailscale.com/admin/settings/oauth">Settings → OAuth clients</a>: Scope <b>Auth Keys</b> (write), Tag <code>tag:streyn-client</code>. Den Tag vorher in der Richtlinie anlegen, siehe unten.'),
  step('In Streyn eintragen', f'{P("Einstellungen → Unterwegs → Tailscale für die Apps")}: Client-ID und Secret. Streyn prüft es sofort. Das Secret bleibt auf dem Server.'),
  step('Streyn einmal zuhause öffnen', 'Jede App bekommt ihren eigenen Einmal-Schlüssel und meldet sich an. Ab dann verbindet sie sich unterwegs von selbst.'),
)}
<p>So erreichen die Apps nur Streyn und sonst nichts im Heimnetz:</p>
{pre('"tagOwners": { "tag:streyn": ["autogroup:admin"], "tag:streyn-client": ["autogroup:admin"] },\n"grants": [{ "src": ["tag:streyn-client"], "dst": ["tag:streyn"], "ip": ["tcp:8484", "tcp:443"] }]', 'Tailscale-Richtlinie')}
<p>Gib dem Server in der Verwaltung den Tag <code>tag:streyn</code>. Die Beschränkung greift erst, wenn die Standard-Regel „alle dürfen alles“ aus der Richtlinie raus ist. Ein normaler Auth-Key geht im selben Feld auch, aber nur für Admin-Konten und nur 90 Tage. Eingeladene brauchen den OAuth-Client.</p>
<h2 id="other">Docker und Windows</h2>
<p>Tailscale auf diesem Rechner von <a href="https://tailscale.com/download">tailscale.com/download</a> installieren, dann die Adresse setzen und den Server neu starten. Windows: in der <code>.env</code> neben dem Server. Docker: in <code>docker-compose.yml</code> das <code>#</code> vor <code>environment:</code> und <code>REMOTE_URL</code> entfernen, dann <code>docker compose up -d</code>.</p>
{pre('REMOTE_URL=http://100.x.y.z:8484', '.env')}
{note('Energiesparen', 'Wenn Android die Tailscale-App im Hintergrund beendet, nimm sie von der Akku-Optimierung aus. Das eingebaute Tailscale von Streyn braucht nichts extra.')}
'''),

('public', F, '', 'Öffentliche Links und Einladungen', None, f'''
{lead('Mit öffentlichen Links öffnet jeder eine geteilte Playlist oder einen Song im Browser, <b>ohne App und ohne Konto</b>. Dein Server bleibt zu.')}
{flow([[N('Browser von Freunden')], [N('musik.labtoso.de/s/', 'die Teilen-Seite')], [N('Tailscale Funnel', 'nur die öffentliche Tür')], [N('Dein Server', '', acc=True)]])}
<h2 id="on">Einschalten</h2>
<p>Den Proxmox-Installer nochmal ausführen und bei <b>Switch on public links?</b> mit <code>y</code> antworten, oder direkt:</p>
{pre('TAILSCALE=1 PUBLIC=1 ' + PX, 'root@pve')}
<p>Unter Debian:</p>
{pre(DEB.replace('sudo bash', 'sudo bash -s -- --tailscale --public'), 'Terminal')}
<p>Die Adresse siehst und änderst du unter {P("Einstellungen → Unterwegs → Öffentliche Links")}. Ausschalten: den Installer nochmal mit <code>PUBLIC=0</code> davor (Proxmox) oder <code>--no-public</code> am Ende (Debian) ausführen. Das stoppt auch den Funnel. Ohne öffentliche Links geht ein geteilter Link nur zuhause und in deinem Tailnet.</p>
<h3 id="public-other">Docker und Windows</h3>
<p>Der Server hört für öffentliche Links auf Port 8485, nur auf diesem Rechner. Auf dem Rechner mit Tailscale:</p>
{pre('tailscale funnel --bg --https=8443 http://127.0.0.1:8485', 'Terminal')}
<p>Dann <code>PUBLIC_URL=https://&lt;name&gt;.&lt;tailnet&gt;.ts.net:8443</code> genauso setzen (<code>.env</code> unter Windows, <code>environment:</code> in <code>docker-compose.yml</code>) und den Server neu starten.</p>
<h2 id="invite">Leute einladen</h2>
{table(['Was', 'Wo'], [
  ['Ein normales Konto auf deinem Server', P('Einstellungen → Nutzer → Einladungslink') + ' (gilt einmal, 7 Tage)'],
  ['Jemand, der eine Playlist bearbeitet', '<b>Teilen → Als Mitwirkenden einladen</b> in der Playlist'],
  ['Jemand, der nur mithört', '<b>Teilen → Als Zuhörer einladen</b>'],
])}
{note('Sicher gebaut', 'Durch die öffentliche Tür sind Einrichtung, Updates, Nutzerverwaltung, Scans, Uploads und Admin-Anmeldungen zu. Anmeldungen sind auf 20 pro Minute begrenzt, eine Einladung macht höchstens 25 Konten.')}
'''),

('settings', F, '', 'Einstellungsdatei', None, f'''
{lead('Der Server liest seine Einstellungen aus <code>/etc/streyn.env</code> im Container und unter Debian, aus einer <code>.env</code> neben dem Server unter Windows, und aus <code>environment:</code> in <code>docker-compose.yml</code> bei Docker.')}
<h2 id="variables">Variablen</h2>
{table(['Variable', 'Standard', 'Bedeutung'], [
  ['<code>MUSIC_DIRS</code>', 'Musikordner', 'Song-Ordner, mehrere getrennt durch <code>:</code> (Windows <code>;</code>)'],
  ['<code>PORT</code>', '<code>8484</code>', 'Port des Servers'],
  ['<code>HOST</code>', '<code>0.0.0.0</code>', 'Adresse, auf der der Server hört'],
  ['<code>DATA_DIR</code>', '<code>data</code>', 'Datenbank, Cover, Uploads'],
  ['<code>SCAN_INTERVAL</code>', '<code>30</code>', 'Minuten zwischen automatischen Scans'],
  ['<code>SERVER_NAME</code>', '<code>Streyn</code>', 'Name in den Apps und auf Teilen-Seiten'],
  ['<code>REMOTE_URL</code>', '–', 'Adresse für unterwegs (setzt der Installer)'],
  ['<code>PUBLIC_URL</code>', '–', 'Adresse für öffentliche Links (setzt der Installer)'],
  ['<code>PUBLIC_PORT</code>', '<code>8485</code>', 'Port der öffentlichen Tür, nur dieser Rechner'],
  ['<code>YOUTUBE_KEY</code>', '–', 'Schlüssel für die YouTube Data API, wie in der App'],
])}
<h2 id="apply">Änderung übernehmen</h2>
{pre('sudo systemctl restart streyn', 'Terminal')}
<p>Docker: <code>docker compose up -d</code> legt den Container mit den neuen Einstellungen neu an. Windows: das Server-Fenster schließen und <code>streyn-server.exe</code> neu starten.</p>
<h2 id="paths">Wo was liegt</h2>
{table(['Was', 'Container und Debian'], [
  ['Einstellungen', '<code>/etc/streyn.env</code>'], ['Programm', '<code>/opt/streyn</code>'],
  ['Daten', '<code>/var/lib/streyn</code>'], ['Sicherungen', '<code>/var/lib/streyn/backups</code>'],
  ['Musik', '<code>/srv/streyn</code>'], ['Protokoll', '<code>journalctl -u streyn -f</code>'],
])}
'''),

('update', F, '', 'Updates und Sicherungen', None, f'''
{lead('Ein Hinweis in der App sagt dir, wenn es eine neue Version gibt. <b>Alles updaten</b> erledigt den Rest in der richtigen Reihenfolge. Nur ein Admin kann den Server aktualisieren.')}
{flow([[N('Alles updaten', 'in der App', acc=True)], [N('1 App', 'neue Version')], [N('2 Sicherung', 'Datenbank-Kopie')], [N('3 Server', 'startet neu')]])}
<p>Alles liegt unter {P("Einstellungen → Updates")}. Vor einem Update aus der App, und vor jedem Update per Installer unter Proxmox und Debian, wird die Datenbank nach <code>backups</code> im Datenordner kopiert. Von jeder Art bleiben fünf. Den PowerShell-Befehl unter Windows nochmal ausführen oder Docker und ZimaOS aktualisieren macht keine Kopie: sichere vorher den Datenordner.</p>
<h2 id="manual">Von Hand aktualisieren</h2>
{table(['System', 'So geht’s'], [
  ['Proxmox', 'Den Installer nochmal ausführen'], ['Debian, Ubuntu', '<code>sudo streyn-update</code>'],
  ['ZimaOS, CasaOS', 'Die App neu starten, oder den Installationsbefehl nochmal ausführen'],
  ['Docker', '<code>git pull && docker compose up -d --build</code>'],
  ['Windows-Server', 'Den PowerShell-Befehl nochmal ausführen'],
  ['Auf diesem Gerät', 'Kommt mit dem App-Update'],
  ['Apps', 'In der App, oder die neue Version über die alte installieren'],
])}
<h2 id="backup">Sichern</h2>
<p>Der Datenordner ist alles, was du brauchst: <code>/var/lib/streyn</code> unter Proxmox und Debian, <code>/DATA/AppData/streyn/data</code> unter ZimaOS, <code>data/</code> bei Docker und neben dem Windows-Server. Er enthält Datenbank, Cover und hochgeladene Songs. Unter Proxmox ist eine Sicherung des ganzen Containers am einfachsten.</p>
<p>Nur dein Geschmacksprofil, mit Wiedergaben, Likes, Playlists und Verlauf, kommt unter {P("Einstellungen → Geschmack &amp; Mix → Algorithmus exportieren")} in eine lesbare JSON-Datei. <b>Algorithmus importieren</b> bringt sie in jedes Konto. Nichts wird gelöscht, nichts doppelt gezählt.</p>
<h2 id="restore">Kopie zurückholen</h2>
<p>Diese Befehle laufen unter Debian, oder unter Proxmox im Container nach <code>pct enter ID</code>. Dort bist du schon root und lässt <code>sudo</code> weg. In <code>/var/lib/streyn/backups</code> gibt es zwei Arten von Kopien: einen <b>Ordner</b> pro Update per Installer, benannt wie <code>2026-12-28_201500_v2.12.9</code>, und eine <b>Datei</b> pro Update aus der App, benannt wie <code>1798490100_v2.12.9.db</code> (die Zahl ist die Zeit in Sekunden). Sehr alte Ordner enthalten stattdessen <code>musik.db</code>: die als <code>streyn.db</code> kopieren.</p>
{steps(
  step('Server stoppen', pre('sudo systemctl stop streyn', 'Terminal')),
  step('Kopie wählen', pre('ls -l /var/lib/streyn/backups', 'Terminal')),
  step('Zurücklegen und starten', 'Aus einem Ordner:' + pre('cd /var/lib/streyn\nsudo rm -f streyn.db-wal streyn.db-shm\nsudo cp -p backups/ORDNER/streyn.db* .\nsudo systemctl start streyn', 'Terminal') + 'Aus einer Datei:' + pre('cd /var/lib/streyn\nsudo rm -f streyn.db-wal streyn.db-shm\nsudo cp -p backups/DATEI.db streyn.db\nsudo systemctl start streyn', 'Terminal')),
)}
'''),

# ───────────────────────────── Probleme ─────────────────────────────
('connection', X, '', 'Verbindung', None, f'''
{lead('Die App oder der Browser erreicht den Server nicht. Geh die Punkte von oben nach unten durch.')}
<h2 id="home">Zuhause</h2>
{fix('Die App findet den Server nicht', '<p>Prüf die Adresse <b>mit Port</b>, zum Beispiel <code>192.168.1.50:8484</code>, und dass das Gerät im selben Netz ist. Öffne das im Browser, es muss <code>"app":"musik"</code> und die Version zeigen:</p>', pre('http://ADRESSE:8484/api/info', 'Browser'), '<p>Keine Antwort? Prüf, ob der Server läuft:</p>', pre('systemctl status streyn', 'Terminal'), '<p>Auf dem Proxmox-Host: <code>pct exec ID -- systemctl status streyn</code>.</p>', tag='häufig', id='not-found')}
{fix('Die Adresse hat sich geändert', '<p>Der Container hat vom Router eine neue Adresse bekommen. Die aktuelle steht in Proxmox unter Container → <b>Übersicht → Notizen</b>, oder führ den Installer nochmal aus. Gib dem Container im Router eine feste IP, damit sie bleibt.</p>', f'<p>Dann in den Apps unter {P("Einstellungen → Konto → Server")} ändern.</p>', id='address')}
{fix('Die App startet offline', '<p>Die App hat den Server nicht erreicht und mit deinen heruntergeladenen Songs gestartet. Bring die Verbindung in Ordnung, dann mit dem Knopf in der Leiste oben wieder online gehen.</p>', id='offline')}
<h2 id="device">Auf diesem Gerät</h2>
{fix('Der lokale Server ließ sich nicht starten', '<p>Die App ganz schließen und neu öffnen. Unter Windows prüfen, ob ein Sicherheitsprogramm <code>streyn-server.exe</code> in <code>%APPDATA%\\Streyn</code> blockiert. Immer noch nichts: die neueste Version über die alte installieren, deine Daten bleiben.</p>', id='local')}
<h2 id="away">Unterwegs</h2>
{fix('Unterwegs geht nichts', '<p>Öffne Streyn einmal zuhause, damit die App die Tailscale-Adresse lernt. Mit der Tailscale-App: Ist sie an und mit demselben Konto angemeldet? Mit dem eingebauten Tailscale: Ist es unter ' + P('Einstellungen → Unterwegs') + ' eingerichtet? Auf dem Server:</p>', pre('tailscale status', 'Terminal'), tag='häufig', id='away-fail')}
{fix('Öffentliche Links öffnen sich nicht', '<p>Prüf, ob öffentliche Links unter ' + P('Einstellungen → Unterwegs → Öffentliche Links') + ' an sind und der Funnel läuft:</p>', pre('tailscale funnel status', 'Terminal'), '<p>Zeigt das nichts, führ den Installer nochmal mit <code>PUBLIC=1</code> aus.</p>', id='public-fail')}
'''),

('music', X, '', 'Musik und Spotify', None, f'''
{lead('Songs fehlen, Spotify verbindet nicht oder die falsche Version läuft.')}
<h2 id="own">Deine eigene Musik</h2>
{fix('Neue Songs tauchen nicht auf', f'<p>Mit einem Admin-Konto {P("Einstellungen → Bibliothek → Bibliothek neu einlesen")} drücken. Prüf, ob die Dateien im Musikordner liegen und in einem Format, das Streyn liest: MP3, FLAC, M4A, AAC, OGG, Opus, WAV, WebM.</p><p>Mit einem Host-Ordner unter Proxmox prüfen, ob er unter <code>/srv/streyn/library</code> eingehängt ist (siehe <a href="#/proxmox/nas">Musik von einem NAS</a>) und lesbar ist.</p>', tag='häufig', id='missing')}
{fix('Titel, Künstler oder Cover stimmen nicht', '<p>Streyn liest sie aus den Tags der Datei. Korrigier die Tags, zum Beispiel mit MusicBrainz Picard oder Mp3tag, dann neu einlesen. Eine <code>cover.jpg</code> neben den Songs gilt als Album-Cover.</p>', id='tags')}
<h2 id="spotify">Spotify</h2>
{fix('Spotify verbindet nicht', '<p>Die Redirect-URI im Spotify-Dashboard muss genau <code>https://musik.labtoso.de/spotify.html</code> sein, dein Spotify-Konto muss unter <b>User Management</b> eingetragen sein, und der Besitzer der Entwickler-App braucht Premium.</p>', tag='häufig', id='connect')}
{fix('Eine Spotify-Playlist ist leer', '<p>Spotify gibt nur die Songs deiner eigenen oder gemeinsamen Playlists heraus. Kopier die Playlist zuerst in Spotify in deine Bibliothek, oder importier eine Exportify-CSV.</p>', id='empty')}
<h2 id="play">Abspielen</h2>
{fix('Die falsche Version eines Songs läuft', f'<p>Der Server nimmt lieber offizielle Uploads und lässt Cover-, Live- und Remix-Versionen aus. Erwischt er trotzdem die falsche, sag uns den Song in einem <a href="{ISSUES}">GitHub-Issue</a>.</p>', id='version')}
{fix('Ein Song wird übersprungen', '<p>Wenn ein Song nirgends zu finden ist, überspringt Streyn ihn, statt anzuhalten. Versuch es später nochmal, oder importier ihn aus einer anderen Quelle.</p>', id='skipped')}
'''),

('appfix', X, '', 'Apps', None, f'''
{lead('Installieren, aktualisieren und die Apps am Laufen halten.')}
<h2 id="android">Android</h2>
{fix('Android installiert die App nicht', '<p>Erlaube Installationen aus der App, mit der du die Datei geöffnet hast, also Browser oder Dateimanager. Android fragt beim ersten Mal.</p>', tag='häufig', id='install')}
{fix('Das Update installiert sich nicht', '<p>Versionen vor 1.8.0 waren mit einem anderen Schlüssel signiert. Streyn einmal deinstallieren und die neue <code>Streyn.apk</code> installieren. Musik und Einstellungen bleiben auf dem Server.</p>', id='signature')}
{fix('Musik stoppt im Hintergrund', '<p>Nimm Streyn in den Android-Einstellungen von der Akku-Optimierung aus.</p>', id='background')}
{fix('Die Glyph-Lichter bleiben dunkel (Nothing Phone)', f'<p>Schalte sie unter {P("Einstellungen → Nothing Glyph")} ein und tipp auf <b>Lichter testen</b>. Sie leuchten, während Musik läuft und Streyn offen auf dem Bildschirm ist. Bei ausgeschaltetem Bildschirm: an derselben Stelle <b>Streyn als Glyph Toy wählen</b>. Nothing gibt die Lichter ab Nothing OS 4 (Android 16) für Apps frei. Steht in den Einstellungen <b>noch nicht freigegeben</b>, aktualisier das Handy.</p>', id='glyph')}
<h2 id="desktop">Windows, Linux und Mac</h2>
{fix('Die App startet, zeigt aber nichts', f'<p>Prüf die Server-Adresse unter {P("Einstellungen → Konto → Server")}. Dann siehe <a href="#/connection">Verbindung</a>.</p>', id='blank')}
{fix('Der Mac sagt, die App sei beschädigt oder von einem unbekannten Entwickler', f'<p>Einmal erlauben unter {P("Systemeinstellungen → Datenschutz &amp; Sicherheit → Trotzdem öffnen")}, oder <code>xattr -dr com.apple.quarantine /Applications/Streyn.app</code> ausführen.</p>', id='mac')}
{fix('Neu anfangen', f'<p>Windows: Streyn unter {P("Einstellungen → Apps → Installierte Apps")} entfernen, <code>%APPDATA%\\Streyn</code> und <code>%LOCALAPPDATA%\\Streyn</code> löschen, neu installieren. Musik und Konto bleiben auf dem Server. Mit <b>Auf diesem Gerät starten</b> gehen auch die Daten des lokalen Servers in <code>%LOCALAPPDATA%\\Streyn\\Server</code> mit, exportier vorher dein Geschmacksprofil.</p>', id='fresh')}
<h2 id="iphone">iPhone</h2>
{fix('Die App öffnet sich nach einer Woche nicht mehr', '<p>Mit einer kostenlosen Apple-ID läuft eine per Sideload installierte App 7 Tage. Öffne AltStore oder SideStore einmal, damit sie Streyn verlängern, oder installier es mit Sideloadly neu.</p>', id='expired')}
'''),

('logs', X, '', 'Protokolle und Fehlerberichte', None, f'''
{lead('Einen Fehler gefunden? Das Protokoll des Servers zeigt meistens, was schiefging. Schick es uns mit ein paar Angaben.')}
<h2 id="read">Protokoll lesen</h2>
{table(['System', 'Befehl'], [
  ['Debian, im Container', '<code>journalctl -u streyn -f</code>'],
  ['Proxmox-Host', '<code>pct exec ID -- journalctl -u streyn -n 200</code>'],
  ['Docker', '<code>docker compose logs -f</code>'],
  ['Windows-Server', 'Das Server-Fenster zeigt das Protokoll'],
  ['Probleme beim Update', '<b>Protokoll zeigen</b> auf dem Update-Bildschirm'],
])}
<h2 id="report">Fehler melden</h2>
{steps(
  step('Version herausfinden', 'Unter ' + P('Einstellungen → Updates') + ', oder <code>http://ADRESSE:8484/api/info</code> öffnen.'),
  step('Schritte aufschreiben', 'Was du gemacht hast, was du erwartet hast und was stattdessen passiert ist.'),
  step('Protokoll kopieren', 'Die Zeilen ab dem Moment, in dem es schiefging. Passwörter und Schlüssel entfernen.'),
  step('Abschicken', f'Als <a href="{ISSUES}">GitHub-Issue</a> oder auf unserem <a class="discord-link" href="{DISCORD}">Discord</a>.'),
)}
'''),
]
