# Putting the Studio on the team server

The server is `team27@51.79.243.238` (Ubuntu 24.04). People open
**https://wayforgestudio.duckdns.org** and log in with the team login (see "Team login" below).
(The old plain-http address on port 5000 was removed, so the login is never sent unencrypted.)

```
browser --> nginx :443 (https) --> /var/www/studio (the website, studio-web/dist)
                               \--> /api --> node server.mjs :8080 (only reachable from the server itself)
                                                 \--> /usr/local/bin/wf_cli (built on the server from wayforge/core)

Navigator (Shri's site, https://navigation.duckdns.org):
browser --> nginx :443 --> /var/www/site2/current (navigator/dist)
                       \--> /api --> Kervin's API, backend/src/server.ts :3000 (service wayforge-api)
                                         \--> Studio backend :8080 /api/published (what was published)
                                         \--> wf_cli (routes)
```

So publishing in the Studio is all it takes: the Navigator asks for the building every time it
opens, so it gets the newest published version straight away. The Studio's "Open in Navigator"
button opens `https://navigation.duckdns.org/?b=<building id>`; without `?b=` the Navigator opens
the building published most recently.

## HTTPS

`wayforgestudio.duckdns.org` is a free DuckDNS name pointing at the server (whoever owns the DuckDNS
account can change it; keep its token private). The certificate is from Let's Encrypt: `setup-vm.sh`
gets it the first time, then certbot renews it by itself every ~60 days and reloads nginx.
Port 80 only answers Let's Encrypt's checks and sends everyone else to https.

```
sudo certbot certificates             when does the certificate expire?
sudo certbot renew --dry-run          test that renewing works
```

## One step (Windows)

Build the 3D viewer in Unity first if you want 3D (Wayforge > Build WebGL Viewer). Then in a
Command Prompt:

```
C:\Users\katie\Documents\SIT\wf-wayforge\wayforge\studio-web\deploy\deploy.bat
```

It builds the Studio and the Navigator, uploads them and runs `setup-vm.sh` on the server. The server only accepts SSH
keys (no password), so your PC's key has to be on the server first - ask someone who can already
log in to add your `id_ed25519.pub` line. The first time takes a few minutes because it installs
things and builds `wf_cli`; after that it's quick. Run it again whenever you want to update the server.

## What setup-vm.sh does on the server

1. installs build-essential, cmake, ninja, nodejs, nginx
2. builds `wf_cli` from `~/wayforge/core` -> `/usr/local/bin/wf_cli`
3. copies the website to `/var/www/studio`
4. runs the backend as a service called `wayforge-studio` (starts by itself, restarts if it crashes)
5. makes the team login, the first time only
6. sets nginx (https, port 443): website + `/api` to the backend, all behind the team login
   (except `GET /api/published`, which the Navigator reads without logging in)
7. sets up the nightly backup (`backup-vm.sh`)
8. (step 5 in its log) installs Kervin's API from `~/wayforge/backend` (`npm ci`), runs it as a
   service called `wayforge-api` on 127.0.0.1:3000, and adds `/api` to the Navigator's nginx site
   (`/etc/nginx/snippets/site2-api.conf`, GET only). It also puts the Navigator website live
   (`deploy.bat` builds `navigator/dist` too), the same way `navigator\deploy\deploy.bat` does, so
   one run updates both sites. The built Navigator calls `/api` on its own site (`navigator/src/api.ts`).
9. (step 9 in its log) installs the MCP server from `~/wayforge/mcp` (`npm ci`) and runs it as a
   service called `wayforge-mcp` on 127.0.0.1:3100. nginx sends it `/mcp` and its sign-in addresses
   without the team login prompt: it has its own sign-in page, which checks the same team login. This
   is what people paste into Claude as a connector (steps on the Studio's **Connect AI** page).
   Sign-ins are kept in `~/wayforge/mcp/data`.

## Team login

The whole site asks for a username and password (anyone could otherwise edit or delete buildings).
The first run of `setup-vm.sh` makes a random password and saves it on the server; to see it:

```
ssh team27@51.79.243.238 cat studio-login.txt
```

Share it with the team privately (not in the repo, not in a public chat). To change it, on the server:

```
sudo apt install apache2-utils                    (once)
sudo htpasswd /etc/nginx/studio.htpasswd studio   type the new password twice
```

and update `~/studio-login.txt` (or delete that file once everyone has the password). No reload is
needed. The MCP sign-in uses the same login, so it changes there too. To sign every AI assistant out:
`rm ~/wayforge/mcp/data/auth.json` and `sudo systemctl restart wayforge-mcp`.

## Backups

Every night at 03:00 Singapore time the server saves the buildings and the
nginx/service configs to `~/backups/vm-backup-<date>.tgz` and keeps the newest 14. Those are still
on the server, so copy them to your PC regularly:

```
wayforge\studio-web\deploy\pull-backups.bat       -> %USERPROFILE%\wayforge-backups
```

Make one right now: `ssh team27@51.79.243.238 wayforge/studio-web/deploy/backup-vm.sh`.
To look inside one: `tar -tzf vm-backup-<date>.tgz`.

## Handy commands on the server

```
sudo systemctl status wayforge-studio        is the backend running?
sudo journalctl -u wayforge-studio -n 50     its last 50 log lines
sudo systemctl restart wayforge-studio       restart it
curl http://127.0.0.1:8080/api/health        should say {"ok":true,...} (straight to the backend, no login)
ls ~/wayforge/studio-web/server/data         the buildings people made
sudo systemctl status wayforge-api           is the Navigator's API running?
sudo journalctl -u wayforge-api -n 50        its last 50 log lines
curl http://127.0.0.1:3000/api/published     what the Navigator can see
sudo systemctl status wayforge-mcp           is the MCP server (AI assistants) running?
sudo journalctl -u wayforge-mcp -n 50        its last 50 log lines
curl http://127.0.0.1:3100/.well-known/oauth-authorization-server   should list its sign-in addresses
ls ~/backups                                 the nightly backups
```

Buildings are saved in `~/wayforge/studio-web/server/data` on the server (backed up nightly, see
"Backups").
