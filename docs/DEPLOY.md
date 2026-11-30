# Deploy SCOUT on Fly Sprites

Everything here was run for real on 2026-11-29 with `sprite` v0.0.1-rc48 on Windows (Git Bash). Where the CLI differs from its own docs, the note says so.

Two Sprites:

| Sprite | Role |
|---|---|
| `scout` | runs SCOUT itself, owns the dashboard and the database |
| `scout-target` | runs the agent being watched; the thing a recovery may checkpoint |

The point of two: the computer doing the repair is never the computer being repaired.

## 0. Prerequisites

- A Fly.io account.
- Node 24+ locally only if you want to run the tests.

## 1. Install the CLI

```powershell
Invoke-WebRequest -Uri "https://sprites-binaries.t3.storage.dev/client/v0.0.1-rc48/sprite-windows-amd64.zip" -OutFile "sprite.zip"
Expand-Archive sprite.zip -DestinationPath $env:USERPROFILE\bin
[Environment]::SetEnvironmentVariable("Path", $env:Path + ";$env:USERPROFILE\bin", "User")
```

## 2. Log in

```bash
sprite login
```

It prints `https://fly.io/cli/sprites/<code>` and waits. **The link is valid for 15 minutes and works once.** Open it on any device, approve, and the waiting CLI picks up the token.

A Fly.io API token from the dashboard is *not* the same thing and `api.sprites.dev` rejects it with `401`. Use `sprite login`, or a token from <https://sprites.dev/account>.

## 3. Create the Sprites

```bash
sprite create scout --skip-console
sprite create scout-target --skip-console
```

`--skip-console` matters: without it the CLI drops you into an interactive shell and the script stops.

## 4. Ship the code

`sprite file push` mangles absolute destinations under Git Bash (`/home/sprite/...` becomes `C:\Program Files\Git\home\sprite\...`). Two workarounds; this is the one that worked:

```bash
git archive --format=tar HEAD -o scout-src.tar        # tracked files only, no node_modules
sprite exec -s scout --file "scout-src.tar:/home/sprite/scout-src.tar" -- \
  bash -c 'mkdir -p /home/sprite/scout && tar xf /home/sprite/scout-src.tar -C /home/sprite/scout && rm /home/sprite/scout-src.tar'
```

`--file` splits on `:`, so the local path must be relative (`scout-src.tar`, not `C:/Users/...`).

Then install dependencies:

```bash
sprite exec -s scout --dir /home/sprite/scout -- bash -c 'npm ci --omit=dev --no-audit --no-fund'
```

Check the runtime first if you like — the base image ships Node 24, which SCOUT needs because it runs TypeScript directly:

```bash
sprite exec -s scout -- node --version
```

## 5. Run it as a service

A hand-started process does not survive a cold boot. A service does.

```bash
sprite exec -s scout -- sprite-env services create scout \
  --cmd node --args "src/server.ts" \
  --dir /home/sprite/scout \
  --http-port 8080 \
  --env "SCOUT_PROJECT_KEY=...,SCOUT_ADMIN_TOKEN=...,SCOUT_DB=/home/sprite/scout/data/scout.db,SCOUT_TARGET_SPRITE=scout-target,PINECONE_CONNECTOR_URL=...,PINECONE_NAMESPACE=scout-incidents" \
  --duration 8s
```

`--cmd` takes the binary only; arguments go in `--args`, comma-separated. The create stream prints the first seconds of output, so a service that dies on startup dies in front of you.

Manage it with:

```bash
sprite exec -s scout -- sprite-env services list
sprite exec -s scout -- sprite-env services restart scout
sprite exec -s scout -- tail -n 50 /.sprite/logs/services/scout.log
```

There is no `journalctl`; the log file is how you see output.

## 5b. Add the worker

The API and the worker are two services on the same Sprite and the same database:

```bash
sprite exec -s scout -- sprite-env services create scout-worker   --cmd node --args "src/server.ts" --dir /home/sprite/scout   --env "SCOUT_ROLE=worker,SCOUT_WORKER_CONCURRENCY=3,SCOUT_JOB_TIMEOUT_MS=60000,SCOUT_ADMIN_TOKEN=...,DATABASE_URL=...,SPRITE_TOKEN=...,PINECONE_CONNECTOR_URL=...,GITHUB_CONNECTOR_URL=...,GITHUB_REPO=...,BOX_CONNECTOR_URL=..."
```

Then recreate the API service with `SCOUT_ROLE=api`. If the worker is down, incidents stay `open` and the API keeps accepting events; nothing is lost and nothing is decided twice.

## 6. Make the URL reachable

```bash
sprite url update -s scout --auth public
sprite url -s scout
```

The CLI calls `url` deprecated in favour of `sprite config update --url-auth`, but both work in rc48. Public is safe here because SCOUT authenticates every dashboard request with `SCOUT_ADMIN_TOKEN` and every agent request with a project key.

## 7. Connectors

Connector calls must originate **inside** a Sprite. SCOUT is, so it can use them; your laptop cannot.

### Pinecone (custom API connector)

Pinecone's documents API is reached on the index host, and the credential goes in `Api-Key`, not `Authorization`:

```bash
sprite api /v1/oauth/connections/custom_api -- -X POST -H "content-type: application/json" -d '{
  "name": "pinecone-scout",
  "base_api_url": "https://<index-host>",
  "access_token": "<pinecone key>",
  "auth_method": "custom_header",
  "auth_custom_header_name": "Api-Key",
  "access_policy": { "allow_all": false, "name_prefix": "scout", "allowed_endpoints": ["/namespaces/*"] }
}'
```

Create the index first with `PINECONE_API_KEY=... node scripts/setup-pinecone.ts`; it prints the host and waits until the index is ready.

> **Gotcha:** the gateway does not forward a default `X-Pinecone-Api-Version`, and without it Pinecone answers `404` for the documents API. SCOUT's adapter always sends `X-Pinecone-Api-Version: 2026-07`.

### OpenRouter (managed)

```bash
sprite api /v1/oauth/connections/provision -- -X POST -H "content-type: application/json" -d '{"provider":"openrouter"}'
```

No key, no OpenRouter account: usage bills to the Sprites plan. On a fresh org it arrives with **zero prepaid credits**, in which case every call answers `403 credits_exhausted`. SCOUT then reports the assessment as `unavailable` rather than inventing one.

## 7b. Point it at a real Postgres server

```bash
DATABASE_URL=postgres://... node scripts/verify-postgres.ts
```

It runs the migrations, writes and reads a full incident chain, checks the append-only audit trigger, then removes its rows. If that prints `{"msg":"ok"}`, set the same `DATABASE_URL` on the service and drop `SCOUT_DATA_DIR`.

## 8. Confirm

```bash
curl -s https://<sprite-url>/healthz
sprite exec -s scout -- bash -c 'curl -s localhost:8080/healthz'
sprite exec -s scout -- bash -c 'curl -s https://api.sprites.dev/v1/gateway/list'   # which connectors the Sprite can see
```

Then drive the demo from the *other* Sprite:

```bash
sprite exec -s scout-target --dir /home/sprite/scout \
  --env "SCOUT_URL=https://<sprite-url>,SCOUT_PROJECT_KEY=...,SPRITE_NAME=scout-target" \
  -- node examples/demo-agent.ts all
```

## Optional: let a recovery touch the target Sprite

`exec`, `checkpoint` and `restore` need `SPRITE_TOKEN` in SCOUT's environment. With the keyring disabled (`sprite org keyring disable`) a token lands in `~/.sprites/sprites.json` after the next login, and can be passed as `SPRITE_TOKEN`.

This is the one place a credential sits inside the Sprite. It is the reason the approved action is deliberately narrow: a checkpoint of `scout-target`, then one fixed command, then an independent read to verify.
