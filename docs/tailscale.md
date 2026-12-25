> Die komplette Anleitung mit Suche, auf Englisch und Deutsch: https://musik.labtoso.de/docs/#/away

# Streyn unterwegs hören (Tailscale)

Zuhause im WLAN finden die Apps deinen Server direkt. Damit das auch unterwegs klappt, verbindet Tailscale dein Handy und deinen Server über ein privates Netz. Es braucht keine Portfreigabe am Router, keine eigene Domain und kein Zertifikat. Für den privaten Gebrauch ist Tailscale kostenlos.

Sobald Tailscale läuft, merkt sich jede App die Adresse für unterwegs. Ist der Server zuhause nicht erreichbar, wechselt die App von selbst dorthin.

## 1. Tailscale-Konto anlegen

Melde dich auf [tailscale.com](https://login.tailscale.com/start) an, zum Beispiel mit Google, Microsoft oder GitHub. Benutze für alle Geräte dasselbe Konto.

## 2. Server einrichten

### Proxmox

Führe in der Shell des Proxmox-Knotens den Installer aus, so wie bei der Installation:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/proxmox.sh)"
```

Bei der Frage **„Use Streyn away from home?“** wählst du **`2) With Tailscale`** (Eingabe `2`). Das geht bei einer neuen Installation und auch bei einem schon laufenden Container.

1. Der Installer gibt dem Container Zugriff auf das Tunnel-Gerät, das Tailscale braucht, und startet ihn einmal neu.
2. Danach erscheint ein Link `https://login.tailscale.com/a/...`. Öffne ihn, melde dich an und bestätige das Gerät **streyn**.
3. Am Ende steht die Adresse für unterwegs, zum Beispiel:

   ```
   On the go:  https://streyn.tail1234.ts.net
   ```

Du findest sie auch in der Proxmox-Oberfläche in den Notizen des Containers.

Wenn du keinen Link öffnen willst, kannst du einen Auth-Key benutzen. Den legst du in der Tailscale-Verwaltung unter **Settings → Keys** an. Der Schlüssel wird verdeckt abgefragt, so landet er nicht im Befehlsverlauf:

```bash
read -rsp "Tailscale auth key: " key; echo
TAILSCALE=1 TS_AUTHKEY="$key" bash -c "$(curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/proxmox.sh)"
unset key
```

### Debian oder Ubuntu (ohne Proxmox)

```bash
curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/install.sh | sudo bash -s -- --tailscale
```

### Docker oder Windows

Installiere Tailscale auf dem Rechner, auf dem der Server läuft, von [tailscale.com/download](https://tailscale.com/download). Trag dann die Adresse in die Einstellungen des Servers ein:

- **Docker:** in `docker-compose.yml` unter `environment`
- **Windows:** in die `.env` neben der exe

```
REMOTE_URL=http://100.x.y.z:8484
```

Die Adresse `100.x.y.z` zeigt dir die Tailscale-App auf diesem Rechner an. Starte danach den Server neu.

## 3. Handy und PC verbinden

<a name="eingebaut"></a>
### Eingebaut (empfohlen): ohne Tailscale-App

Streyn für Android, Windows, Linux und Mac hat eine eigene Tailscale-Verbindung. Sie braucht kein VPN-Profil und keine Admin-Rechte, und andere VPNs laufen weiter. Erreichen weder die Adresse zuhause noch eine Tailscale-App den Server, startet die App sie von selbst. Ein Wächter prüft sie alle 15 Sekunden und startet sie neu, wenn sie nicht mehr antwortet. Zuhause im WLAN ruht sie.

Einmal einrichten:

1. In der Tailscale-Verwaltung die Richtlinie unter **Access controls** ergänzen, damit die Apps nur Streyn erreichen:

   ```json
   "tagOwners": { "tag:streyn": ["autogroup:admin"], "tag:streyn-client": ["autogroup:admin"] },
   "grants": [{ "src": ["tag:streyn-client"], "dst": ["tag:streyn"], "ip": ["tcp:8484", "tcp:443"] }]
   ```

   Dem Server-Gerät (**streyn**) unter **Machines** den Tag `tag:streyn` geben.
   Die Beschränkung greift nur, wenn die Standard-Regel „alle dürfen alles“ (`"src": ["*"], "dst": ["*"]`) nicht mehr in der Richtlinie steht.
2. Unter [Settings → OAuth clients](https://login.tailscale.com/admin/settings/oauth) einen OAuth-Client anlegen: Scope **Auth Keys** mit Schreibrecht, Tag `tag:streyn-client`.
3. In Streyn unter **Einstellungen → Unterwegs → Tailscale für die Apps** Client-ID und Secret eintragen und speichern. Streyn prüft sie sofort. Das Secret bleibt auf dem Server und geht nie an ein Gerät.
4. Jede App einmal zuhause öffnen. Sie holt sich einen eigenen Einmal-Schlüssel, meldet sich an und merkt sich die Anmeldung.

Ein normaler Auth-Key (`tskey-auth-…`) geht im Secret-Feld auch, läuft aber nach 90 Tagen ab. Den Stand siehst du auf jedem Gerät unter **Einstellungen → Unterwegs → Eingebautes Tailscale**.

### Mit der Tailscale-App

1. Installiere die Tailscale-App:
   - Android: [Play Store](https://play.google.com/store/apps/details?id=com.tailscale.ipn)
   - Windows, Linux, macOS: [tailscale.com/download](https://tailscale.com/download)
2. Melde dich mit demselben Konto an und schalte Tailscale ein.
3. Öffne Streyn einmal zuhause im WLAN. Dabei merkt sich die App die Adresse für unterwegs.

Das war's. Unterwegs probiert die App zuerst die Adresse zuhause und wechselt dann nach ein paar Sekunden auf Tailscale.

Beim ersten Wechsel musst du dich einmal neu anmelden, weil es für die App eine andere Adresse ist. Danach bleibst du angemeldet.

Du kannst die Tailscale-Adresse auch direkt als Server-Adresse in der App eintragen. Mit eingeschaltetem Tailscale klappt das zuhause und unterwegs.

In der App siehst du die Adresse unter **Einstellungen → Unterwegs**.

<a name="public"></a>
## Playlists öffentlich teilen

Mit öffentlichen Links öffnet sich eine geteilte Playlist für jeden, auch ohne Tailscale und ohne dein Netz. Der Link sieht so aus:

```
https://musik.labtoso.de/s/#Ab3dEfGh2kLm@musik.tail1234.ts.net:8443
```

Die Seite liegt auf musik.labtoso.de, die Musik kommt direkt von deinem Server. Dafür öffnet Tailscale Funnel eine zweite Tür (Port 8443) ins Internet. Hinter dieser Tür antwortet der Server nur auf das Nötigste:

- geteilte Playlists, Alben und Songs anhören (auch Spotify-Songs, die laufen wie in der App über YouTube Music)
- Einladungen zum Mitwirken annehmen, mit neuem oder vorhandenem Konto
- die Web-App für eingeladene Leute, damit sie Songs hinzufügen können

Von außen gesperrt sind die Ersteinrichtung, Updates, Nutzerverwaltung, Ordner-Scan, Hochladen und jede Anmeldung mit einem Admin-Konto. Anmeldeversuche sind auf 20 pro Minute begrenzt.

### Einschalten

Führe den Installer noch einmal aus (Proxmox wie oben) und antworte bei **„Switch on public links? [y/N]“** mit `y`. Ohne Frage geht es mit (schaltet Tailscale gleich mit ein, falls es im Container noch fehlt):

```bash
TAILSCALE=1 PUBLIC=1 bash -c "$(curl -fsSL https://raw.githubusercontent.com/Labtoso/Musik/main/deploy/proxmox.sh)"
```

Auch so kann Tailscale beim ersten Start noch nach einer Anmeldung oder einer Freigabe für Funnel fragen.

Fragt Tailscale beim ersten Mal nach einer Freigabe für **Funnel**, öffnest du den angezeigten Link und bestätigst. Danach steht am Ende `Public links: https://streyn.….ts.net:8443`. In der App findest du die Adresse unter **Einstellungen → Unterwegs → Öffentliche Links**.

### Teilen

In einer Playlist auf **Teilen** tippen:

- **Link zum Anhören:** jeder mit dem Link kann die Playlist hören.
- **Mitwirkende einladen:** wer den Link öffnet, legt ein Konto an (oder meldet sich an) und kann danach Songs hinzufügen und entfernen. Ein Einladungslink reicht für bis zu 25 neue Konten.

Ausschalten: Installer mit `PUBLIC=0` ausführen oder in den Einstellungen bei **Öffentliche Links** das Feld leeren und speichern.

### Docker oder Windows

Der Server hört für öffentliche Links auf Port 8485 (nur auf diesem Rechner). Auf dem Rechner mit Tailscale:

```bash
tailscale funnel --bg --https=8443 http://127.0.0.1:8485
```

Dann `PUBLIC_URL=https://<name>.<tailnet>.ts.net:8443` in die Einstellungen (`docker-compose.yml` oder `.env`) eintragen und den Server neu starten. Ein anderer Tunnel (zum Beispiel Cloudflare Tunnel) auf Port 8485 geht genauso, Hauptsache die Adresse beginnt mit `https://`.

## Wenn es nicht klappt

| Problem | Lösung |
|---|---|
| Kein Link erscheint, Fehler `/dev/net/tun` | Führe den Proxmox-Installer noch mal aus und wähle **`2) With Tailscale`**. Er ergänzt das Gerät und startet den Container neu. |
| Die Adresse beginnt mit `http://100.` statt `https://` | In der Tailscale-Verwaltung unter **DNS** sind MagicDNS oder HTTPS-Zertifikate aus. Das funktioniert trotzdem. Für den schöneren Namen schaltest du beides ein und führst den Installer noch mal aus. |
| Unterwegs kommt „Server nicht erreichbar“ | Prüfe, ob Tailscale auf dem Handy eingeschaltet ist (Schlüssel-Symbol in der Statusleiste) und ob du dasselbe Konto benutzt. |
| Akku-Sparmodus beendet Tailscale | Nimm Tailscale in den Android-Einstellungen von der Akku-Optimierung aus. |

Status im Container ansehen:

```bash
pct exec <ID> -- tailscale status
pct exec <ID> -- tailscale serve status
pct exec <ID> -- tailscale funnel status
```
