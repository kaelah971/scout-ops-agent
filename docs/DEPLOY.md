# Deploy SCOUT on a Fly Sprite

SCOUT itself runs on one Sprite (`scout`). The agent it watches runs on a second Sprite (`scout-target`), so SCOUT's own computer is never the thing being repaired.

## 1. CLI and login (Windows PowerShell)

```powershell
Invoke-WebRequest -Uri "https://sprites-binaries.t3.storage.dev/client/v0.0.1-rc48/sprite-windows-amd64.zip" -OutFile "sprite-windows-amd64.zip"
Expand-Archive sprite-windows-amd64.zip -DestinationPath $env:USERPROFILE\bin
[Environment]::SetEnvironmentVariable("Path", $env:Path + ";$env:USERPROFILE\bin", "User")
sprite login
```

## 2. Create the Sprites

```bash
sprite create scout
sprite create scout-target
sprite exec -s scout-target -- mkdir -p /tmp/scout-demo-scratch
```

## 3. Connectors (Fly dashboard → Sprites → Connectors)

Add **TypeSafeAI** (an API key from console.typesafe.ai) and **Pinecone**. Restrict each to the `scout` Sprite. Then, on the Sprite, find the connection IDs:

```bash
sprite exec -s scout -- curl -s https://api.sprites.dev/v1/gateway/list
```

Set `TYPESAFE_CONNECTOR_URL` and `PINECONE_CONNECTOR_URL` to `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>`. For Pinecone, the URL must point at the index data plane, so check the connector's path format in `gateway/list`.

## 4. Ship the code and run it as a service

```bash
sprite exec -s scout -- git clone <your repo> /home/sprite/scout
sprite exec -s scout --dir /home/sprite/scout -- npm ci --omit=dev
sprite exec -s scout -- sprite-env services create scout --cmd node --args "src/server.ts" --dir /home/sprite/scout --http-port 8080 \
  --env SCOUT_PROJECT_KEY=...,SCOUT_ADMIN_TOKEN=...,TYPESAFE_CONNECTOR_URL=...,PINECONE_CONNECTOR_URL=...,SPRITE_TOKEN=...,SCOUT_TARGET_SPRITE=scout-target
sprite url update -s scout --auth public   # the dashboard and API do their own token auth
sprite url -s scout
```

## 5. Run the demo agent on the target Sprite

```bash
sprite exec -s scout-target --env SCOUT_URL=https://<scout-url>,SCOUT_PROJECT_KEY=...,SPRITE_NAME=scout-target -- node /home/sprite/scout/examples/demo-agent.ts all
```
