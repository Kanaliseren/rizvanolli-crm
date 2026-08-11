# Private GPT-5.6 Sol provider

Twenty uses a private CLIProxyAPI service to reach `gpt-5.6-sol` through an approved Codex OAuth account. CLIProxyAPI exposes None, Minimal, Low, Medium, High, and XHigh reasoning as separate selectable models; Twenty does not store or send an API key.

## Boundary and data flow

```text
Twenty server/worker
  -> http://cliproxy.railway.internal:8317/v1
  -> CLIProxyAPI persistent OAuth volume
  -> Codex upstream
```

- Keep `cliproxy` private. Do not add a Railway public domain or TCP proxy.
- Keep `api-keys: []`. The private Railway network is the inbound trust boundary.
- Keep `disable-image-generation: "chat"` so Minimal reasoning remains valid. This stops CLIProxy's hosted image-generation tool injection on chat endpoints while leaving dedicated image endpoints available; it does not remove image inputs from the configured models.
- Store the base64-encoded Codex OAuth document only in the sealed `CLIPROXY_AUTH_JSON_B64` Railway variable on `cliproxy`.
- Mount a persistent Railway volume at `/root/.cli-proxy-api` so refreshed OAuth state survives deploys and restarts.
- Do not set `OPENAI_API_KEY` or any CLIProxy API key on Twenty.
- Treat prompts, tool inputs, CRM records, and model output sent through this path as data disclosed to the authenticated upstream account.

## Twenty configuration

Set these values identically on the server and worker:

| Variable | Value |
| --- | --- |
| `AI_PROVIDERS` | The reviewed JSON below |
| `AI_MODELS_DEFAULT_FAST` | `["cliproxy/gpt-5.6-sol-low"]` |
| `AI_MODELS_DEFAULT_SMART` | `["cliproxy/gpt-5.6-sol-high"]` |
| `AI_MODELS_DEFAULT_RECOMMENDED` | All six reviewed model IDs from the JSON below |

```json
{
  "cliproxy": {
    "npm": "@ai-sdk/openai-compatible",
    "name": "cliproxy",
    "label": "CLIProxy Codex OAuth",
    "authType": "credentials",
    "baseUrl": "http://cliproxy.railway.internal:8317/v1",
    "models": [
      {
        "name": "gpt-5.6-sol-none",
        "label": "GPT-5.6 Sol (None)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with no reasoning effort",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      },
      {
        "name": "gpt-5.6-sol-minimal",
        "label": "GPT-5.6 Sol (Minimal)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with minimal reasoning",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      },
      {
        "name": "gpt-5.6-sol-low",
        "label": "GPT-5.6 Sol (Low)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with low reasoning",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      },
      {
        "name": "gpt-5.6-sol-medium",
        "label": "GPT-5.6 Sol (Medium)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with medium reasoning",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      },
      {
        "name": "gpt-5.6-sol-high",
        "label": "GPT-5.6 Sol (High)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with high reasoning",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      },
      {
        "name": "gpt-5.6-sol-xhigh",
        "label": "GPT-5.6 Sol (XHigh)",
        "description": "GPT-5.6 Sol through private CLIProxy Codex OAuth with xhigh reasoning",
        "contextWindowTokens": 372000,
        "modalities": ["text", "image"],
        "supportsReasoning": true
      }
    ]
  }
}
```

The `authType` marker is required because Twenty v2.27.0 does not register a base-URL-only provider. It does not add an API key or Authorization header; the OpenAI-compatible provider factory receives no `apiKey` value. Twenty v2.27.0 does not expose a dynamic reasoning-effort control for OpenAI-compatible providers, so CLIProxy aliases the same upstream model once per supported effort. `IS_CONFIG_VARIABLES_IN_DB_ENABLED=false` remains unchanged, so these settings belong in Railway variables rather than the admin-panel mutation.

## Rollout

1. Create the `cliproxy` service from `services/cliproxy`, using `railway.json` as its config path.
2. Add a persistent volume mounted at `/root/.cli-proxy-api`.
3. Set `PORT=8317`, then seal the approved OAuth document in `CLIPROXY_AUTH_JSON_B64` without printing it.
4. Deploy and confirm terminal `SUCCESS`, `/v1/models` returns 200, and no public domain or TCP proxy exists.
5. From a service in the same Railway environment, verify `/v1/models` contains all six `gpt-5.6-sol-*` aliases and run a minimal chat-completions request against each one.
6. Set the four reviewed AI variables on both Twenty services and wait for both deployments to reach terminal `SUCCESS`.
7. In **Settings → AI → Models**, keep recommended models enabled and confirm all six GPT-5.6 Sol reasoning levels are available.
8. Start a new AI chat and verify a short response and one harmless read-only CRM tool call.

## Rotation and rollback

To rotate OAuth, place the replacement encoded document in `CLIPROXY_AUTH_JSON_B64`, stop the service, replace only `/root/.cli-proxy-api/codex-auth.json` on the mounted volume, and redeploy. Verify the model list and a minimal request before restoring Twenty traffic.

To roll back without losing CRM data:

1. Remove the six `cliproxy/gpt-5.6-sol-*` IDs from the three Twenty model preference variables on server and worker, then remove the `cliproxy` entry from `AI_PROVIDERS` on both services.
2. Wait for both Twenty deployments to reach terminal `SUCCESS` and verify the model is absent from Settings → AI.
3. Stop the private `cliproxy` service. Do not delete its volume until an approved credential-retention decision is recorded.
4. Revoke the Codex OAuth grant upstream if the integration is retired rather than paused.
