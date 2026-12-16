# Hosted conversation model handoff

Open **Conversation archive**, select an active hosted conversation, and expand **Model handoff**. Choose an endpoint and select **Review handoff**. The review shows the destination, how many prior messages the current budget allows, how JARVIS will reconstruct the history, and the expiry time. **Use this model** pins future turns in this conversation to the reviewed endpoint. Generation begins only when someone sends a turn. A destination on the private network requires explicit consent to send this history and future turns. The selected endpoint persists across host restarts.

## Configure a receiving endpoint

Multiple destinations use the existing inference router configuration. Each destination needs an administrator-configured ID, private origin, provider, and exact advertised model. Existing task restrictions, output caps, input byte limits and readiness checks apply to pinned turns. If the selected endpoint cannot serve a turn, the turn fails and can be retried or a different handoff reviewed. One standalone llama.cpp host with a fixed `JARVIS_MODEL` and private `JARVIS_LLAMA_URL` appears as `configured`. Automatic discovery with an unspecified model offers no handoff targets. [Inference router configuration](FRIDAY-INFERENCE.md)

Set the optional `JARVIS_HANDOFF_PROFILES` JSON object to enable same-endpoint prefix eligibility. Its keys are configured endpoint IDs. Each value needs five lowercase, 64-character SHA-256 digests derived from the actual deployment. For example, produce the object from existing, verified digest values on the host:

```sh
export JARVIS_HANDOFF_PROFILES="$(node --input-type=module -e '
  const keys = ["weights","tokenizer","runtime","template","context"];
  const values = keys.map(k => [k,process.env["SHA256_" + k.toUpperCase()]]);
  if (values.some(([,v]) => !/^[0-9a-f]{64}$/.test(v || ""))) process.exit(1);
  console.log(JSON.stringify({desk:Object.fromEntries(values)}));
')"
```

| Fingerprint | What to hash |
| --- | --- |
| weights | Exact model artifact or canonical manifest of all shard digests |
| tokenizer | Tokenizer artifact or canonical manifest covering vocabulary and tokenizer configuration |
| runtime | Runtime binary/build and inference settings relevant to cached state |
| template | Exact chat template, including special-token handling |
| context | Context length, positional settings, attention options, cache types and other prefix-affecting configuration |

Update the digests when deployment contents change. The host treats them as operator declarations. The ordinary OpenAI-compatible endpoint supplies a model ID and may supply cache counts. It does not attest to the deployed files. A missing profile permits text handoffs. A changed deployment fingerprint requires a fresh review.

## What crosses a handoff

SQLite stores the user-scoped conversation, approved target identity, turn receipts and a short-lived review ticket. One pending ticket is allowed per session. The ticket binds a random ID, session, source and target identities, hash of the system instruction and ordered bounded history, turn revision and five-minute expiry. A new turn, suspend/resume, target/profile change or replacement review invalidates approval. Inference recomputes eligibility at generation time in case the context budget, elapsed time or configuration has changed since review.

| Condition | Generation behavior |
| --- | --- |
| Same exact endpoint, model and complete declared profile, fresh checked source receipt, exact prior prefix | The host sends the full bounded message list. The llama.cpp request includes `cache_prompt: true`. The server decides how much of its resident prefix it can reuse. |
| Different endpoint/model, incomplete profile, changed prefix, missing source receipt, or expired receipt | The host sends bounded messages for fresh processing. Explicitly selected llama.cpp gets `cache_prompt: false`. Other providers receive their ordinary text interface with no cache handle. |
| Provider unavailable, unhealthy, or outside its configured task/size limits | The pinned turn fails. No alternative receives the text. |
| Host restarts or previous prefix is evicted | Stored text and the approved target survive. In-memory prefix availability must be reported by the provider. |

The conversation archive shows the endpoint, replay mode, replayed history bytes, time to first text and any upstream-reported cached-token count. A missing count is displayed as unreported. A zero is a reported zero. Time to first text measures from dispatch to the first nonempty text delta. It excludes session admission and readiness probes. The receipts contain hashes and provider metadata. Original turns stay within their originating user/session. The implementation sends no stored GPU key/value tensors, hidden anchors, or recurrent states.

## Authenticated host API

Use the same bearer token as hosted conversations. Read `GET /api/sessions/<session-id>` for `handoff.targets`, the selected endpoint and any pending review. Target descriptions include the model, location and declared fingerprint metadata, without origin credentials.

1. `POST /api/sessions/<session-id>/handoff` with `{"target":"desk"}`. Include `"allowLan":true` after consenting to a private LAN target. The response includes the ticket's `id`, `policy`, `expiresAt` and history summary.
2. `POST /api/sessions/<session-id>/handoff-apply` with `{"ticketId":"<id>"}`. An expired ticket returns 410. Changes to the session or target, and replay of a consumed ticket, return 409.
3. Use the regular `POST /api/sessions/<session-id>/turns` and turn polling endpoints. Inspect `usage.handoff`, `usage.route`, `usage.firstTokenMs` and `cache.reportedCachedPromptTokens`.

## Measure the ordinary llama.cpp baseline

Run against a private, already running llama.cpp server. Use a single server slot for the most reproducible initial comparison, record the model/build/context settings, and avoid concurrent loads. The command sends synthetic text only. An optional `JARVIS_BENCHMARK_KEY` supplies a bearer token for the benchmark host.

```sh
node scripts/benchmark-session-prefix.mjs http://127.0.0.1:8080 EXACT_MODEL_ID 4
```

Each round primes both arms separately with a unique prefix and the same-shaped history. The follow-up requests alternate order between rounds and explicitly set `cache_prompt` on/off. The JSON output includes each time to first text, elapsed time, prompt/cache counts where reported, and median latency per arm. The off arm requests fresh prompt processing, which does not imply cold storage, model reload, or a machine restart. Run the protocol regression tests with `node --test test/session-handoff.test.js test/conversation-host.test.js`. These tests use authenticated JARVIS requests and HTTP/SSE providers on loopback. Fixture timings describe the test harness only.

CrossReplay reconstructs recurrent state using learned mappings and sparse hidden-state anchors for specific hybrid model pairs. JARVIS implements the session protocol and the ordinary llama.cpp baseline. Reproducing the paper's cross-model algorithm requires additional runtime interfaces and qualified model-pair artifacts. [CrossReplay paper](https://arxiv.org/abs/2612.10955) · [llama.cpp server interface](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
