from lib import *
from diag import flow, N

S, D, A, F, X = 'Server', 'On this device', 'App only', 'Going further', 'When something breaks'
REC = 'Recommended'

PAGES = [
# ───────────────────────────── start ─────────────────────────────
('', '', '', 'Start', 'Set up Streyn <em>your way.</em>', f'''
{lead('Streyn is one app on every device. It needs a server that keeps your songs, your taste profile and your playlists. Pick where that server runs, then follow the path. <b>About ten minutes</b> either way.')}
<h2 id="ways" data-wide>Three ways</h2>
<div class="ways">
{way('Server', REC, '', 'Runs on a home server, NAS or always-on PC. Phone and computer share one library, one taste profile and remote control, even when your laptop is off.', 'Proxmox · Debian · ZimaOS · Docker · Windows', 'install', 'Get started', pri=True)}
{way('On this device', '', '', 'No server to set up. The app starts its own server in the background while it is open and stops it when you close it. Updates come with the app.', 'Android · Windows · Linux · macOS', 'device', 'Get started')}
{way('App only', '', '', 'Someone already runs a Streyn server, you or a friend. Install the app and enter its address once.', 'Android · iPhone · Windows · Linux · macOS · Browser', 'join', 'Get started')}
</div>
<h2 id="how">How it fits together</h2>
<p>The server keeps your music and does the work. Every app plays from it, so a song you like on the phone is liked on the computer too.</p>
{flow([[N('Your files', 'MP3, FLAC, …'), N('Catalog', 'names, covers'), N('YouTube Music', 'the sound')],
       [N('Streyn server', 'at home or on this device|library · mix · streaming', acc=True)],
       [N('Phone', 'Android, iPhone'), N('Computer', 'Windows, Linux, Mac'), N('Browser', 'web player')]], ['', 'streams'])}
<p>The three ways only differ in where the server runs. You can switch later under {P('Settings → Account → Server')}, and take your taste profile along with an export.</p>
<h2 id="more">Once it plays</h2>
{lks(
  lk('spotify', 'Connect Spotify and import playlists', 'Every song in full, names and covers from the catalog.'),
  lk('away', 'Listen on the go', 'Reach your server from anywhere with Tailscale, built into the apps.'),
  lk('public', 'Share with friends', 'Public links and invitations, no app needed for them.'),
  lk('update', 'Updates and backups', 'One button in the app, and how to restore a copy.'),
  lk('connection', 'Something does not work?', 'The common problems and how to fix them.'),
)}
'''),

# ───────────────────────────── server path ─────────────────────────────
('install', S, REC, 'Install the server', None, f'''
{lead('Pick your system and run <b>one command</b>. Running it again later updates the server. Your music and settings stay.')}
{facts(('Time', 'about 5 min'), ('Needs', '2 cores · 2 GB RAM · 8 GB disk'), ('Then', 'the apps'))}
<h2 id="system">Pick your system</h2>
{tabs([
  ('Proxmox', f'''<p>On the Proxmox host: click the node, open <b>Shell</b> and paste:</p>
{pre(PX, 'root@pve')}
<p>It creates a small Debian container, asks three things and prints the address at the end:</p>
<ul><li>a <b>music folder</b> on the host, or none and you upload songs in the app,</li><li>whether you want <b>Tailscale</b> for listening on the go (you can add it later),</li><li>with Tailscale and HTTPS on, whether <b>public links</b> should work for anyone.</li></ul>
{note('Recommended', 'Proxmox is the easiest way. Backups and updates of the whole container are one click. Every option: <a href="#/proxmox">Proxmox in detail</a>.')}'''),
  ('Debian / Ubuntu', f'''<p>On the machine that should run Streyn:</p>
{pre(DEB, 'Terminal')}
<p>Installs the <code>streyn</code> service, the data goes to <code>/var/lib/streyn</code>, the music folder is <code>/srv/streyn</code>. Options go after <code>bash -s --</code>:</p>
{pre(f'curl -fsSL {RAW}/install.sh | sudo bash -s -- --music /mnt/music --port 8484 --tailscale', 'Terminal')}
{table(['Option', 'Meaning'], [
  ['<code>--music DIR</code>', 'Your music folder'], ['<code>--port N</code>', 'Server port (8484)'],
  ['<code>--tailscale</code> / <code>--no-tailscale</code>', 'Set up Tailscale for on the go, or do not ask'],
  ['<code>--ts-authkey KEY</code>', 'Log in to Tailscale without opening a link'],
  ['<code>--public</code> / <code>--no-public</code>', 'Public links for anyone (needs Tailscale)'],
  ['<code>--version vX.Y.Z</code>', 'Install a certain version instead of the newest'],
])}'''),
  ('ZimaOS / CasaOS', f'''<p>In the terminal of ZimaOS or CasaOS:</p>
{pre(ZIMA, 'Terminal')}
<p>Streyn appears as an app on the dashboard. Put songs into <code>Media/Music</code>. The app fetches the newest server every time it starts, so restarting it is the update.</p>
<p>Or paste <a href="https://github.com/Labtoso/Musik/blob/main/deploy/zimaos.yml">zimaos.yml</a> into the app store under <b>Install a customized app → Import</b>.</p>'''),
  ('Docker', f'''<p>On a machine with Docker and Git:</p>
{pre(DOCK, 'Terminal')}
<p>Music goes into <code>music/</code>, the data into <code>data/</code> next to <code>docker-compose.yml</code>. The server listens on port 8484.</p>'''),
  ('Windows', f'''<p>In PowerShell, in the folder where the server should live:</p>
{pre(WIN, 'PowerShell')}
<p>This always fetches the newest server, so running it again is the update. It plays your <b>Music</b> folder. For another folder put <code>MUSIC_DIRS=D:\\Music</code> into a <code>.env</code> file next to the exe. The server runs as long as its window is open.</p>'''),
], 'sys')}
<h2 id="check">What you should see</h2>
<p>At the end the installer prints the address of your server. On Proxmox it looks like this:</p>
{pre('Streyn 2.13.0 installed in new container 105.\nWeb app: http://192.168.1.50:8484\nServer address (app): http://192.168.1.50:8484', 'Output')}
<p>Debian prints <code>Open: http://…</code>, ZimaOS <code>Streyn: http://…</code>. With Docker and Windows the address is the computer’s IP with port 8484. Open it in a browser. When the sign-up page appears, the server works. Write the address down, the apps need it once.</p>
{note('No page?', 'The address does not open or no address was printed: see <a href="#/connection">Connection problems</a>.', warn=True)}
'''),

('apps', S, REC, 'Get the apps', None, f'''
{lead('Download Streyn for your devices and <b>enter the server address once</b>. The browser works without any download.')}
{facts(('Time', 'about 2 min'), ('Devices', 'Android · iPhone · Windows · Linux · macOS · Browser'))}
<h2 id="downloads">Downloads</h2>
{table(['Device', 'File', 'How'], [
  ['Android', '<code>Streyn.apk</code>', 'Open it and allow installs from this source. Plays in the background with lock screen controls, Android Auto and voice assistants.'],
  ['Windows', '<code>Streyn.exe</code>', 'Run the setup. It installs for your user, without admin rights, and starts Streyn.'],
  ['Linux', '<code>Streyn.AppImage</code>', 'Make it executable and start it, see below.'],
  ['Mac', '<code>Streyn-macOS.dmg</code>', 'For Macs with an M chip. Drag Streyn into Applications, see below.'],
  ['iPhone, iPad', '<code>Streyn.ipa</code>', 'Install it with AltStore, SideStore or Sideloadly, see below.'],
  ['Browser', '–', 'Open the server address, or <b>Web player</b> on the website.'],
])}
<p>Every file is on <a href="../#download">musik.labtoso.de</a> and in the <a href="{REL}">latest release</a>. All apps carry the same version number.</p>
<h2 id="connect">Connect the app</h2>
{steps(
  step('Enter the address', 'The app asks for it on the first start, for example <code>192.168.1.50:8484</code>. The <code>http://</code> is optional.'),
  step('Sign in', 'With the account you create on the <a href="#/first">first start</a>, or create it right here.'),
  step('Done', f'The address is saved. Change it later in the apps under {P("Settings → Account → Server")}.'),
)}
<h2 id="linux">Linux</h2>
{pre('chmod +x Streyn.AppImage && ./Streyn.AppImage', 'Terminal')}
<h2 id="apple">Mac</h2>
{steps(
  step('Install', 'Open <code>Streyn-macOS.dmg</code> and drag Streyn into <b>Applications</b>.'),
  step('Allow the first start', f'Streyn is not from the App Store, so macOS stops the first start. Open {P("System Settings → Privacy &amp; Security")}, scroll down and click <b>Open Anyway</b>. From then on it starts normally.'),
  step('Updates', f'Come right from the app under {P("Settings → Updates")}.'),
)}
<p>Without the click, this does the same in Terminal:</p>
{pre('xattr -dr com.apple.quarantine /Applications/Streyn.app', 'Terminal')}
<h2 id="iphone">iPhone and iPad</h2>
<p>Apps outside the App Store are installed with a sideload tool. It signs Streyn with your Apple ID.</p>
{steps(
  step('Get a sideload tool', '<a href="https://altstore.io">AltStore</a> or <a href="https://sidestore.io">SideStore</a> (they update by themselves), or <a href="https://sideloadly.io">Sideloadly</a> on the computer.'),
  step('Add the Streyn source', 'In AltStore or SideStore add <code>https://musik.labtoso.de/altstore.json</code> as a source and install Streyn. With Sideloadly open <code>Streyn.ipa</code> instead.'),
  step('Trust the app', f'The first time: {P("Settings → General → VPN &amp; Device Management")}, your Apple ID, <b>Trust</b>. On iOS 16 and newer also switch on {P("Settings → Privacy &amp; Security → Developer Mode")}.'),
)}
{note('Free Apple ID', 'A sideloaded app runs for 7 days with a free Apple ID. AltStore and SideStore renew it in the background.')}
<h2 id="windows-files">Where Windows keeps things</h2>
<p>The program and its prefs are in <code>%APPDATA%\\Streyn</code>, offline songs, sign-in and cache in <code>%LOCALAPPDATA%\\Streyn</code>. Remove the app under {P("Settings → Apps → Installed apps")}.</p>
'''),

('first', S, REC, 'First start', None, f'''
{lead('Create your account, go through the short setup and add your music. Then press play.')}
{facts(('Time', 'about 3 min'), ('Works for', 'server and on this device'))}
<h2 id="steps">Four steps</h2>
{steps(
  step('Create the first account', 'Open the server address in a browser or an app. The first account is the <b>admin</b>: it can update the server and invite people.'),
  step('Go through the setup', f'Language, look, the music and artists you like, sound, and on the computer whether Discord may show what you listen to. Every step can be skipped. Run it again any time under {P("Settings → General → Setup")}.'),
  step('Add your music', f'Copy songs into the music folder, or use the <b>plus</b> button and <b>Add your own music</b>, or drag files into the window. The folder is read every 30 minutes, right away with {P("Settings → Library → Rescan library")} (admin).'),
  step('Play', 'Start <b>Your mix</b> on the home page. Streyn learns from what you play to the end, skip or like.'),
)}
{shot('x-welcome.webp', 'The first setup step', 'The setup after the first sign-in')}
<h2 id="formats">Music it reads</h2>
<p>MP3, FLAC, M4A, AAC, OGG, Opus, WAV and WebM. Title, artist and album come from the tags of the file, the cover from the file or from <code>cover.jpg</code> or <code>folder.jpg</code> next to it.</p>
<h2 id="folder">Where the music folder is</h2>
{table(['System', 'Music folder'], [
  ['Proxmox, Debian', '<code>/srv/streyn</code>, or your host folder from <code>MUSIC_HOST_DIR</code>'],
  ['ZimaOS, CasaOS', '<code>Media/Music</code>'],
  ['Docker', '<code>music/</code> next to <code>docker-compose.yml</code>'],
  ['Windows server', 'your <b>Music</b> folder, or <code>MUSIC_DIRS</code>'],
  ['On this device', 'your <b>Music</b> folder on the computer, uploads on Android'],
])}
{note('Next', 'Want every song, not only your files? <a href="#/spotify">Connect Spotify</a>. Listening away from home? <a href="#/away">On the go</a>.')}
'''),

# ───────────────────────────── on this device ─────────────────────────────
('device', D, '', 'Run on this device', None, f'''
{lead('No home server needed. The app starts <b>its own server in the background</b> while it is open and stops it when you close the app completely.')}
{facts(('Time', 'about 2 min'), ('Devices', 'Android · Windows · Linux · macOS'))}
<h2 id="start">Start it</h2>
{steps(
  step('Install the app', 'Get Streyn for your device from the <a href="#/apps">downloads</a>.'),
  step('Pick Run on this device', 'On the first start the app asks for a server address. Below it press <b>Run on this device</b>.'),
  step('Wait a moment', 'The screen says <b>Starting local server</b>. The first start takes a little longer, later ones are quick.'),
  step('Create your account', 'Name and password, then the <a href="#/first">setup</a>. From then on the app opens straight into your music.'),
)}
<h2 id="how">How it behaves</h2>
<ul>
  <li>The server only listens on this device (<code>127.0.0.1</code>). Nothing on your network or the internet can reach it.</li>
  <li>It runs as long as the app is open and ends when you close the app completely. Music in the background keeps it running on Android.</li>
  <li>It is updated together with the app under {P("Settings → Updates")}.</li>
  <li>Only this app can create the account. Another program on the device cannot take it over.</li>
</ul>
<h2 id="music">Your music</h2>
<p>On Windows, Linux and Mac Streyn reads your <b>Music</b> folder. On Android use the <b>plus</b> button and <b>Add your own music</b>. Songs from the catalog and imported playlists play like on a server.</p>
{table(['Device', 'Where the local server keeps its data'], [
  ['Windows', '<code>%LOCALAPPDATA%\\Streyn\\Server</code>'],
  ['Linux, Mac', '<code>Server</code> next to the app’s offline storage'],
  ['Android', 'inside the app, removed when you uninstall it'],
])}
<h2 id="limits">What it cannot do</h2>
<p>A local server belongs to one device. Your phone and your computer do not share a library, there is no listening on the go, no public links and no remote control between devices. iPhone has no local mode.</p>
{note('Outgrown it?', f'Set up a <a href="#/install">server</a>, export your taste profile under {P("Settings → Taste &amp; mix → Export algorithm")}, import it on the server and switch under {P("Settings → Account → Server")}.')}
'''),

# ───────────────────────────── app only ─────────────────────────────
('join', A, '', 'Join a server', None, f'''
{lead('Someone already runs Streyn, you or a friend. You only need the app, the <b>server address</b> and an account.')}
{facts(('Time', 'about 2 min'), ('Devices', 'Android · iPhone · Windows · Linux · macOS · Browser'))}
<h2 id="steps">Three steps</h2>
{steps(
  step('Get an account', 'The admin of the server makes an <b>invite link</b>. Open it, pick a name and a password. The link works once and for 7 days.'),
  step('Install the app', 'From the <a href="#/apps">downloads</a>. Or skip this and use the browser.'),
  step('Enter the address and sign in', 'For example <code>192.168.1.50:8484</code>, or the Tailscale address the admin gives you. Change it later in the app under ' + P('Settings → Account → Server') + '.'),
)}
<h2 id="admin">For the admin</h2>
{table(['To invite', 'Where'], [
  ['A normal account', P('Settings → Users → Invite link')],
  ['Someone who edits one playlist', 'In the playlist: <b>Share → Invite as contributor</b>'],
  ['Someone who only listens along', 'In the playlist: <b>Share → Invite as listener</b>'],
])}
<p>Friends outside your home reach the server over <a href="#/away">Tailscale</a>. For a single song or playlist they need no account at all: send a <a href="#/public">public link</a>.</p>
'''),

# ───────────────────────────── further ─────────────────────────────
('proxmox', F, '', 'Proxmox in detail', None, f'''
{lead('The installer asks only what it needs. With options you set everything up front, for example a music folder on your NAS.')}
<h2 id="options">Options</h2>
<p>Put them in front of the command. The last column says what still counts when you run the installer again on a container that already exists.</p>
{pre('MUSIC_HOST_DIR=/mnt/pve/nas/music ' + PX, 'root@pve')}
{table(['Option', 'Meaning', 'Existing container'], [
  ['<code>MUSIC_HOST_DIR</code>', 'Host folder with your music, mounted read-only at <code>/srv/streyn/library</code>', 'no'],
  ['<code>CTID</code>', 'Container number, otherwise the next free one', 'no'],
  ['<code>CT_CORES</code> <code>CT_DISK</code>', 'Cores, disk in GB (2 · 8)', 'no'],
  ['<code>CT_RAM</code> <code>CT_SWAP</code>', 'RAM and swap in MB (2048 · 2048)', 'only raised'],
  ['<code>CT_BRIDGE</code> <code>CT_STORAGE</code>', 'Network bridge (<code>vmbr0</code>) and storage', 'no'],
  ['<code>TAILSCALE=1</code> / <code>0</code>', 'Tailscale on or off without asking', 'yes'],
  ['<code>TS_AUTHKEY</code>', 'Tailscale key, so you do not have to open a link', 'yes'],
  ['<code>PUBLIC=1</code> / <code>0</code>', 'Public links on or off', 'yes'],
])}
<h2 id="commands">On the host</h2>
<p>Replace <code>ID</code> with the container number the installer printed.</p>
{table(['What', 'Command'], [
  ['Logs', '<code>pct exec ID -- journalctl -u streyn -f</code>'],
  ['Settings', '<code>pct exec ID -- nano /etc/streyn.env</code>'],
  ['Restart', '<code>pct exec ID -- systemctl restart streyn</code>'],
  ['Address and version', 'Container → <b>Summary → Notes</b> in the Proxmox web UI'],
])}
<h2 id="nas">Music from a NAS</h2>
<p>Mount the share on the Proxmox host first, for example as storage under <code>/mnt/pve/…</code>. For a new container pass that path as <code>MUSIC_HOST_DIR</code>. Inside the container it shows up as <code>/srv/streyn/library</code>, read only. For a container that already exists, add it by hand and restart:</p>
{pre('pct set ID -mp0 /mnt/pve/nas/music,mp=/srv/streyn/library,ro=1\npct reboot ID', 'root@pve')}
'''),

('spotify', F, '', 'Spotify and imports', None, f'''
{lead('Search and the catalog work without any login. With Spotify connected you also get <b>your own Spotify playlists</b>. The sound always comes from the official upload on YouTube Music.')}
{flow([[N('Spotify', 'title, artist, cover')], [N('Your server', 'finds the official|upload on YouTube Music', acc=True)], [N('Your app', 'plays the whole song')]], ['metadata', 'stream'])}
<h2 id="connect">Connect Spotify</h2>
{steps(
  step('Create a Spotify app', 'On <a href="https://developer.spotify.com/dashboard">developer.spotify.com</a> create an app and tick <b>Web API</b>.'),
  step('Add the redirect URI', 'Exactly this address:' + pre('https://musik.labtoso.de/spotify.html', 'Redirect URI')),
  step('Add yourself as a user', 'Under <b>User Management</b> of the Spotify app, add the Spotify account you want to use.'),
  step('Connect in Streyn', f'{P("Settings → Sources → Manage sources")}, paste the client ID and press <b>Connect Spotify</b>. The connection is saved on the server for all your apps.'),
)}
{note('Limits', 'Since February 2026 the owner of the developer app needs Premium, at most 5 users are allowed, and Spotify only hands out the songs of your own or collaborative playlists. Copy other playlists into your library first, or import an Exportify CSV.', warn=True)}
<h2 id="import">Import playlists</h2>
<p>{P("Settings → Sources → Import")}: paste a link or pick a file. Songs you own play from your library, the rest through the source. Imported songs keep playing even when their source is switched off later.</p>
{table(['Source', 'What you can import'], [
  ['Spotify', 'Your playlists, liked songs, albums'],
  ['YouTube, YouTube Music', 'Playlist link'],
  ['SoundCloud', 'Playlist or track link'],
  ['Deezer', 'Playlist or album link'],
  ['File', 'CSV (for example Exportify), M3U, TXT'],
])}
<h2 id="youtube-key">YouTube key</h2>
<p>Optional. With a YouTube Data API v3 key from Google Cloud, entered under {P("Settings → Sources")}, imports run faster and YouTube search is available. Without it everything still works.</p>
'''),

('away', F, '', 'On the go', None, f'''
{lead('At home the apps reach your server over Wi-Fi. With Tailscale they reach it <b>from anywhere</b>, with no port forwarding and nothing open to the internet.')}
{flow([[N('At home', 'phone on Wi-Fi'), N('Away', 'mobile data, other Wi-Fi')],
       [N('Your router', 'home network'), N('Tailscale', 'private, encrypted')],
       [N('Streyn server', 'same server|same music', acc=True)]], pairs={0: [(0, 0, ''), (1, 1, 'acc dash')], 1: [(0, 0, ''), (1, 0, 'acc dash')]})}
<h2 id="server">On Proxmox or Debian</h2>
{steps(
  step('Run the installer again', 'Pick <b>2) With Tailscale</b>. Your data stays.'),
  step('Sign in', 'Open the link it shows and sign in to Tailscale (free).'),
  step('Switch on HTTPS if asked', 'Click <b>Enable HTTPS</b> on <a href="https://login.tailscale.com/admin/dns">login.tailscale.com/admin/dns</a>, then press Enter in the installer.'),
  step('Open Streyn once at home', 'From then on the app switches to the Tailscale address by itself when you are away.'),
)}
<p>The address is shown under {P("Settings → On the go")}.</p>
<h3 id="authkey">Without opening a link</h3>
<p>Create an auth key in the Tailscale admin under <b>Settings → Keys</b>, then:</p>
{pre('read -rsp "Tailscale auth key: " key; echo\nTAILSCALE=1 TS_AUTHKEY="$key" ' + PX + '\nunset key', 'root@pve')}
<h2 id="built-in">Built into the apps</h2>
<p>Streyn for Android, Windows, Linux and Mac carries its own Tailscale connection. The server needs Tailscale first, set up as on this page (<a href="#/away/server">Proxmox and Debian</a>, <a href="#/away/other">Docker and Windows</a>). No Tailscale app, no VPN profile, no admin rights, and other VPNs keep working. When neither the home address nor a Tailscale app reaches the server, the app connects by itself and reconnects when it stops answering.</p>
{steps(
  step('Create an OAuth client', 'In the Tailscale admin under <a href="https://login.tailscale.com/admin/settings/oauth">Settings → OAuth clients</a>: scope <b>Auth Keys</b> (write), tag <code>tag:streyn-client</code>. Add the tag to your policy first, see below.'),
  step('Enter it in Streyn', f'{P("Settings → On the go → Tailscale for the apps")}: client ID and secret. Streyn checks it right away. The secret stays on the server.'),
  step('Open Streyn once at home', 'Each app gets its own one-time key and logs in. From then on it connects by itself when you are away.'),
)}
<p>Let the apps reach only Streyn, nothing else at home:</p>
{pre('"tagOwners": { "tag:streyn": ["autogroup:admin"], "tag:streyn-client": ["autogroup:admin"] },\n"grants": [{ "src": ["tag:streyn-client"], "dst": ["tag:streyn"], "ip": ["tcp:8484", "tcp:443"] }]', 'Tailscale policy')}
<p>Give the server the tag <code>tag:streyn</code> in the admin console. The limit only applies once the default allow-all rule is gone from the policy. A plain auth key also works in the same field, but only for admin accounts and only for 90 days. Invited people need the OAuth client.</p>
<h2 id="other">Docker and Windows</h2>
<p>Install Tailscale on that computer from <a href="https://tailscale.com/download">tailscale.com/download</a>, then set the address and restart the server. Windows: in the <code>.env</code> next to the server. Docker: remove the <code>#</code> in front of <code>environment:</code> and <code>REMOTE_URL</code> in <code>docker-compose.yml</code>, then run <code>docker compose up -d</code>.</p>
{pre('REMOTE_URL=http://100.x.y.z:8484', '.env')}
{note('Battery saver', 'If Android stops the Tailscale app in the background, exclude it from battery optimisation. The built-in Tailscale of Streyn needs nothing extra.')}
'''),

('public', F, '', 'Public links and invites', None, f'''
{lead('Public links let anyone open a shared playlist or song in the browser, <b>without an app or an account</b>. Your server stays closed.')}
{flow([[N("Friend's browser")], [N('musik.labtoso.de/s/', 'the share page')], [N('Tailscale Funnel', 'only the public door')], [N('Your server', '', acc=True)]])}
<h2 id="on">Switch it on</h2>
<p>Run the Proxmox installer again and answer <code>y</code> to <b>Switch on public links?</b>, or directly:</p>
{pre('TAILSCALE=1 PUBLIC=1 ' + PX, 'root@pve')}
<p>On Debian:</p>
{pre(DEB.replace('sudo bash', 'sudo bash -s -- --tailscale --public'), 'Terminal')}
<p>See or change the address under {P("Settings → On the go → Public links")}. Switch it off by running the installer again with <code>PUBLIC=0</code> in front (Proxmox) or <code>--no-public</code> at the end (Debian). That also stops the funnel. Without public links a shared link only works at home and in your tailnet.</p>
<h3 id="public-other">Docker and Windows</h3>
<p>The server listens for public links on port 8485, on this computer only. On the computer with Tailscale:</p>
{pre('tailscale funnel --bg --https=8443 http://127.0.0.1:8485', 'Terminal')}
<p>Then set <code>PUBLIC_URL=https://&lt;name&gt;.&lt;tailnet&gt;.ts.net:8443</code> the same way (<code>.env</code> on Windows, <code>environment:</code> in <code>docker-compose.yml</code>) and restart the server.</p>
<h2 id="invite">Invite people</h2>
{table(['What', 'Where'], [
  ['A normal account on your server', P('Settings → Users → Invite link') + ' (works once, for 7 days)'],
  ['Someone who edits a playlist', '<b>Share → Invite as contributor</b> in the playlist'],
  ['Someone who only listens along', '<b>Share → Invite as listener</b>'],
])}
{note('Safe by design', 'Through the public door, setup, updates, user management, scans, uploads and admin sign-ins are closed. Sign-ins are limited to 20 a minute, one invitation makes at most 25 accounts.')}
'''),

('settings', F, '', 'Settings file', None, f'''
{lead('The server reads its settings from <code>/etc/streyn.env</code> in the container and on Debian, from a <code>.env</code> next to the server on Windows, and from <code>environment:</code> in <code>docker-compose.yml</code> with Docker.')}
<h2 id="variables">Variables</h2>
{table(['Variable', 'Default', 'Meaning'], [
  ['<code>MUSIC_DIRS</code>', 'music folder', 'Song folders, several separated by <code>:</code> (Windows <code>;</code>)'],
  ['<code>PORT</code>', '<code>8484</code>', 'Server port'],
  ['<code>HOST</code>', '<code>0.0.0.0</code>', 'Address the server listens on'],
  ['<code>DATA_DIR</code>', '<code>data</code>', 'Database, covers, uploads'],
  ['<code>SCAN_INTERVAL</code>', '<code>30</code>', 'Minutes between automatic scans'],
  ['<code>SERVER_NAME</code>', '<code>Streyn</code>', 'Name in the apps and on share pages'],
  ['<code>REMOTE_URL</code>', '–', 'Address on the go (the installer sets it)'],
  ['<code>PUBLIC_URL</code>', '–', 'Address for public links (the installer sets it)'],
  ['<code>PUBLIC_PORT</code>', '<code>8485</code>', 'Port of the public door, this computer only'],
  ['<code>YOUTUBE_KEY</code>', '–', 'YouTube Data API key, the same as in the app'],
])}
<h2 id="apply">Apply a change</h2>
{pre('sudo systemctl restart streyn', 'Terminal')}
<p>Docker: <code>docker compose up -d</code> creates the container again with the new settings. Windows: close the server window and start <code>streyn-server.exe</code> again.</p>
<h2 id="paths">Where things are</h2>
{table(['What', 'Container and Debian'], [
  ['Settings', '<code>/etc/streyn.env</code>'], ['Program', '<code>/opt/streyn</code>'],
  ['Data', '<code>/var/lib/streyn</code>'], ['Backups', '<code>/var/lib/streyn/backups</code>'],
  ['Music', '<code>/srv/streyn</code>'], ['Logs', '<code>journalctl -u streyn -f</code>'],
])}
'''),

('update', F, '', 'Updates and backups', None, f'''
{lead('A note in the app tells you when a new version is out. <b>Update all</b> does the rest in the right order. Only an admin can update the server.')}
{flow([[N('Update all', 'in the app', acc=True)], [N('1 App', 'new version')], [N('2 Backup', 'database copy')], [N('3 Server', 'restarts')]])}
<p>Everything lives under {P("Settings → Updates")}. Before an update from the app, and before every update with the installer on Proxmox and Debian, the database is copied to <code>backups</code> in the data folder. Five of each kind are kept. Running the PowerShell command again on Windows, or updating Docker and ZimaOS, makes no copy: save the data folder first.</p>
<h2 id="manual">Update by hand</h2>
{table(['System', 'How'], [
  ['Proxmox', 'Run the installer again'], ['Debian, Ubuntu', '<code>sudo streyn-update</code>'],
  ['ZimaOS, CasaOS', 'Restart the app, or run the install command again'],
  ['Docker', '<code>git pull && docker compose up -d --build</code>'],
  ['Windows server', 'Run the PowerShell command again'],
  ['On this device', 'Comes with the app update'],
  ['Apps', 'In the app, or install the new version over the old one'],
])}
<h2 id="backup">Back up</h2>
<p>The data folder is all you need: <code>/var/lib/streyn</code> on Proxmox and Debian, <code>/DATA/AppData/streyn/data</code> on ZimaOS, <code>data/</code> with Docker and next to the Windows server. It holds the database, covers and uploaded songs. On Proxmox the easiest is a backup of the whole container.</p>
<p>Your taste profile alone, with plays, likes, playlists and history, goes into one readable JSON file under {P("Settings → Taste &amp; mix → Export algorithm")}. <b>Import algorithm</b> brings it into any account. Nothing is deleted and nothing is counted twice.</p>
<h2 id="restore">Restore a copy</h2>
<p>Run these on Debian, or on Proxmox inside the container after <code>pct enter ID</code>, where you are already root and leave out <code>sudo</code>. There are two kinds of copies in <code>/var/lib/streyn/backups</code>: a <b>folder</b> per installer update, named like <code>2026-12-28_201500_v2.12.9</code>, and a <b>file</b> per update from the app, named like <code>1798490100_v2.12.9.db</code> (the number is the time in seconds). Very old folders may hold <code>musik.db</code> instead: copy it as <code>streyn.db</code>.</p>
{steps(
  step('Stop the server', pre('sudo systemctl stop streyn', 'Terminal')),
  step('Pick a copy', pre('ls -l /var/lib/streyn/backups', 'Terminal')),
  step('Put it back and start', 'From a folder:' + pre('cd /var/lib/streyn\nsudo rm -f streyn.db-wal streyn.db-shm\nsudo cp -p backups/FOLDER/streyn.db* .\nsudo systemctl start streyn', 'Terminal') + 'From a file:' + pre('cd /var/lib/streyn\nsudo rm -f streyn.db-wal streyn.db-shm\nsudo cp -p backups/FILE.db streyn.db\nsudo systemctl start streyn', 'Terminal')),
)}
'''),

# ───────────────────────────── fixes ─────────────────────────────
('connection', X, '', 'Connection', None, f'''
{lead('The app or the browser cannot reach the server. Go through the checks from top to bottom.')}
<h2 id="home">At home</h2>
{fix('The app cannot find the server', '<p>Check the address <b>with the port</b>, for example <code>192.168.1.50:8484</code>, and that the device is on the same network. Open this in a browser, it must show <code>"app":"musik"</code> and the version:</p>', pre('http://ADDRESS:8484/api/info', 'Browser'), '<p>No answer? Check that the server runs:</p>', pre('systemctl status streyn', 'Terminal'), '<p>On the Proxmox host: <code>pct exec ID -- systemctl status streyn</code>.</p>', tag='common', id='not-found')}
{fix('The address changed', '<p>The container got a new address from your router. The current one is in Proxmox under container → <b>Summary → Notes</b>, or run the installer again. Give the container a fixed IP in your router to keep it.</p>', f'<p>Then change it in the apps under {P("Settings → Account → Server")}.</p>', id='address')}
{fix('The app opens offline', '<p>The app could not reach the server and started with your downloaded songs. Fix the connection, then press the button in the bar at the top to go online again.</p>', id='offline')}
<h2 id="device">On this device</h2>
{fix('The local server could not start', '<p>Close the app completely and open it again. On Windows check that no security tool blocks <code>streyn-server.exe</code> in <code>%APPDATA%\\Streyn</code>. Still nothing: install the newest version over the old one, your data stays.</p>', id='local')}
<h2 id="away">On the go</h2>
{fix('Nothing works away from home', '<p>Open Streyn once at home so the app learns the Tailscale address. With the Tailscale app: is it on and signed in with the same account? With the built-in Tailscale: is it set up under ' + P('Settings → On the go') + '? On the server:</p>', pre('tailscale status', 'Terminal'), tag='common', id='away-fail')}
{fix('Public links do not open', '<p>Check that public links are on under ' + P('Settings → On the go → Public links') + ' and that the funnel runs:</p>', pre('tailscale funnel status', 'Terminal'), '<p>If it shows nothing, run the installer again with <code>PUBLIC=1</code>.</p>', id='public-fail')}
'''),

('music', X, '', 'Music and Spotify', None, f'''
{lead('Songs missing, Spotify not connecting or the wrong version playing.')}
<h2 id="own">Your own music</h2>
{fix('New songs do not show up', f'<p>Press {P("Settings → Library → Rescan library")} with an admin account. Check that the files are in the music folder and in a format Streyn reads: MP3, FLAC, M4A, AAC, OGG, Opus, WAV, WebM.</p><p>With a host folder on Proxmox, check that it is mounted at <code>/srv/streyn/library</code> (see <a href="#/proxmox/nas">Music from a NAS</a>) and readable.</p>', tag='common', id='missing')}
{fix('Title, artist or cover are wrong', '<p>Streyn reads them from the tags of the file. Fix the tags, for example with MusicBrainz Picard or Mp3tag, then rescan. A <code>cover.jpg</code> next to the songs works as the album cover.</p>', id='tags')}
<h2 id="spotify">Spotify</h2>
{fix('Spotify does not connect', '<p>The redirect URI in the Spotify dashboard must be exactly <code>https://musik.labtoso.de/spotify.html</code>, your Spotify account must be added under <b>User Management</b>, and the owner of the developer app needs Premium.</p>', tag='common', id='connect')}
{fix('A Spotify playlist is empty', '<p>Spotify only hands out the songs of your own or collaborative playlists. Copy the playlist into your library on Spotify first, or import an Exportify CSV.</p>', id='empty')}
<h2 id="play">Playing</h2>
{fix('The wrong version of a song plays', f'<p>The server prefers official uploads and skips covers, live and remix versions. If it still picks the wrong one, tell us the song in a <a href="{ISSUES}">GitHub issue</a>.</p>', id='version')}
{fix('A song is skipped', '<p>When a song can not be found anywhere, Streyn skips it instead of stopping. Try again later, or import it from another source.</p>', id='skipped')}
'''),

('appfix', X, '', 'Apps', None, f'''
{lead('Installing, updating and running the apps.')}
<h2 id="android">Android</h2>
{fix('Android does not install the app', '<p>Allow installs from the app you opened the file with, the browser or the file manager. Android asks the first time.</p>', tag='common', id='install')}
{fix('The update does not install', '<p>Versions before 1.8.0 were signed with another key. Uninstall Streyn once and install the new <code>Streyn.apk</code>. Your music and settings stay on the server.</p>', id='signature')}
{fix('Music stops in the background', '<p>Exclude Streyn from battery optimisation in the Android settings.</p>', id='background')}
{fix('The Glyph lights stay dark (Nothing Phone)', f'<p>Switch them on under {P("Settings → Nothing Glyph")} and press <b>Test lights</b>. They light up while music plays and Streyn is open on screen. With the screen off: <b>Pick Streyn as Glyph Toy</b> in the same place. Nothing unlocks the lights for apps from Nothing OS 4 (Android 16). If the settings say <b>not unlocked yet</b>, update the phone.</p>', id='glyph')}
<h2 id="desktop">Windows, Linux and Mac</h2>
{fix('The app starts but shows nothing', f'<p>Check the server address under {P("Settings → Account → Server")}. Then see <a href="#/connection">Connection</a>.</p>', id='blank')}
{fix('Mac says the app is damaged or from an unknown developer', f'<p>Allow it once under {P("System Settings → Privacy &amp; Security → Open Anyway")}, or run <code>xattr -dr com.apple.quarantine /Applications/Streyn.app</code>.</p>', id='mac')}
{fix('Start fresh', f'<p>Windows: remove Streyn under {P("Settings → Apps → Installed apps")}, delete <code>%APPDATA%\\Streyn</code> and <code>%LOCALAPPDATA%\\Streyn</code>, install again. Your music and account stay on the server. With <b>Run on this device</b> the local server data in <code>%LOCALAPPDATA%\\Streyn\\Server</code> goes too, export your taste profile first.</p>', id='fresh')}
<h2 id="iphone">iPhone</h2>
{fix('The app stops opening after a week', '<p>With a free Apple ID a sideloaded app runs for 7 days. Open AltStore or SideStore once so it renews Streyn, or install it again with Sideloadly.</p>', id='expired')}
'''),

('logs', X, '', 'Logs and bug reports', None, f'''
{lead('Found a bug? The log of the server usually shows what went wrong. Send it to us with a few details.')}
<h2 id="read">Read the log</h2>
{table(['System', 'Command'], [
  ['Debian, inside the container', '<code>journalctl -u streyn -f</code>'],
  ['Proxmox host', '<code>pct exec ID -- journalctl -u streyn -n 200</code>'],
  ['Docker', '<code>docker compose logs -f</code>'],
  ['Windows server', 'The server window shows the log'],
  ['Update problems', '<b>Show log</b> on the update screen'],
])}
<h2 id="report">Report a bug</h2>
{steps(
  step('Find the version', 'Under ' + P('Settings → Updates') + ', or open <code>http://ADDRESS:8484/api/info</code>.'),
  step('Write down the steps', 'What you did, what you expected and what happened instead.'),
  step('Copy the log', 'The lines from the moment it went wrong. Remove passwords and keys.'),
  step('Send it', f'As a <a href="{ISSUES}">GitHub issue</a> or on our <a class="discord-link" href="{DISCORD}">Discord</a>.'),
)}
'''),
]
