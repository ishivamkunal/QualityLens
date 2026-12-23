# QualityLens on your own domain

This folder runs QualityLens as a website for your team: people open
`https://qa.example.com`, sign in and scan, with nothing to install.

It suits **one organisation, or customers you know**. It is not built for
strangers signing up: see [What this is not](#what-this-is-not).

```
visitor ──https──▶ caddy ──▶ app ──▶ egress ──▶ the websites being tested
```

The app has no route to the internet or to the machine it runs on. Its only
way out is the egress filter, which looks up every address itself and refuses
private ones.

## What you need

- A domain or subdomain.
- A Linux server with Docker and the Compose plugin. Start with 4 CPU cores,
  8 GB of memory and 40 GB of disk: each scan wants about 2 cores and 1.5 GB.
- Ports 80 and 443 open to the internet. Nothing else needs to be.

## Set it up

1. Point the domain at the server: a DNS `A` record with its IP address (and
   `AAAA` if it has IPv6).
2. Put this repository on the server and create the settings file:

   ```sh
   cp deploy/.env.example deploy/.env
   nano deploy/.env        # DOMAIN and ADMIN_EMAIL
   ```

3. Build and start. The first build takes several minutes.

   ```sh
   docker compose -f deploy/compose.yaml up -d --build
   ```

4. Check that it is set up safely. Every line must say `ok`.

   ```sh
   docker compose -f deploy/compose.yaml exec app node server/selfcheck.js
   ```

5. Read the one-time password for `ADMIN_EMAIL`, open the site and choose your
   own:

   ```sh
   docker compose -f deploy/compose.yaml logs app
   ```

   Not there any more? Make a new one:

   ```sh
   docker compose -f deploy/compose.yaml exec app node cli.js serve reset-password you@example.com
   ```

The certificate is requested and renewed by itself once the domain points at
the server.

### Ubuntu

Ubuntu 23.10 and later stop ordinary programs from creating the namespaces
Chromium's sandbox is made of. If the self-check says the browser sandbox does
not work, allow them on the server:

```sh
echo kernel.apparmor_restrict_unprivileged_userns=0 | sudo tee /etc/sysctl.d/60-qualitylens.conf
sudo sysctl --system
```

This lifts the restriction for every program on that machine, so use a server
that does nothing else. Do not turn the sandbox off instead: it is what stands
between a hostile page and your results.

## People

An admin adds people under **People** and gives each one their one-time
password. There is no email sending.

| Role | May |
|---|---|
| Viewer | read results |
| Member | also scan, triage, approve baselines, change monitors |
| Admin | also add and remove people, and read the activity log |

Each workspace has its own process, folder and results. Someone in one
workspace cannot see another.

## Settings

All in `deploy/.env`; run `docker compose -f deploy/compose.yaml up -d` after a
change.

| Setting | Default | Meaning |
|---|---|---|
| `DOMAIN` | required | The address people open |
| `ADMIN_EMAIL` | required | The first admin |
| `WORKSPACE_NAME` | `Main` | Name of the first workspace |
| `TZ` | `UTC` | Clock used by monitors, for example `Europe/London` |
| `MAX_SCANS` | `2` | Scans at the same time |
| `MAX_PAGES` | `200` | Pages in one scan |
| `APP_MEMORY` | `4g` | Memory limit for the app |
| `ALLOW_NETWORKS` | none | Private networks this server may test, for example `10.20.0.0/16` for a staging network. Everyone who can scan can then reach them |
| `EGRESS_PORTS` | `80,443,8080,8443` | Ports a tested website may use |

## Update

```sh
git pull
docker compose -f deploy/compose.yaml up -d --build
docker compose -f deploy/compose.yaml exec app node server/selfcheck.js
```

A scan that is running stops, so update when nobody is scanning. Update at
least monthly: it carries the browser's security fixes.

## Back up and restore

Accounts, setups and results are in the `qualitylens_data` volume.

```sh
docker compose -f deploy/compose.yaml stop app
docker run --rm -v qualitylens_data:/data:ro -v "$PWD":/backup alpine tar czf /backup/qualitylens-backup.tgz -C /data .
docker compose -f deploy/compose.yaml start app
```

Restore into an empty volume:

```sh
docker compose -f deploy/compose.yaml stop app
docker run --rm -v qualitylens_data:/data -v "$PWD":/backup alpine tar xzf /backup/qualitylens-backup.tgz -C /data
docker compose -f deploy/compose.yaml start app
```

The backup holds screenshots and account records. Store it like one.
`docker compose down` keeps the data; `down -v` deletes it.

## What this is not

- **Not a public sign-up service.** All scans share one container and one
  kernel. Selling scans to strangers needs a throwaway virtual machine per
  scan, proof that they own the website they point it at, and abuse handling.
- **No single sign-on (SAML/OIDC) or automatic provisioning (SCIM) yet.**
- **Browser journeys and visual comparison** work as in the app. Visual
  baselines belong to the machine that made them: fonts differ between Windows
  and Linux, so start new baselines on the server.
