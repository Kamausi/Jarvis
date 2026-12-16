# JARVIS host inference

This optional operator process manages a single local llama.cpp server on a trusted Linux host. It does not install a runtime, download weights, replace an existing process, or turn on remote access. The iPhone and Chromebook stay clients. Existing unmanaged providers continue to work. The verification gate applies to launches made by this supervisor only.

## Check an existing host

Use the Node version in package.json and a modern Git supporting `--no-lazy-fetch`. Run these commands from the project root.

```sh
node scripts/host-inference.mjs status
node --test test/host-inference.test.js
node scripts/host-inference.mjs audit-revision /srv/llama.cpp "$(git -C /srv/llama.cpp rev-parse HEAD)"
```

The first command only reads a private control socket and, if needed, checks a loopback HTTP `/props` endpoint with a short timeout and redirects disabled. An existing external process always remains unverified, even if it reports a recent build. The same filtered summary is available at `GET /api/host/inference` to the development operator or configured Firebase registry owner. This route has no lifecycle controls. Never publish the local llama.cpp port.

The revision check is entirely local. It resolves the exact 40-character commit and tests each upstream fix with `git merge-base --is-ancestor` against the reviewed revision. Replace refs, grafts and automatic remote retrieval are disabled. A shallow checkout, unavailable Git objects, incompatible Git or uncertain results block admission. A cherry-picked backport without the upstream merge in its history requires separate review. Exit code 1 indicates incomplete or failed verification.

## Patch evidence

Each row links the ZDI disclosure, the upstream pull request and the pinned commit. These checks cover the nine listed disclosures. An ancestor can have its changes reverted later. Inspect later changes, linked libraries and build provenance separately before approving a binary.

| Advisory | CVE | Upstream change | Pinned commit |
| --- | --- | --- | --- |
| [ZDI-26-1079](https://www.zerodayinitiative.com/advisories/ZDI-26-1079/) | CVE-2026-131837 | [#32133](https://github.com/ggml-org/llama.cpp/pull/32133) | [09452cdeddfff66d16b8ac81a6c66291215448b4](https://github.com/ggml-org/llama.cpp/commit/09452cdeddfff66d16b8ac81a6c66291215448b4) |
| [ZDI-26-1078](https://www.zerodayinitiative.com/advisories/ZDI-26-1078/) | CVE-2026-131836 | [#32132](https://github.com/ggml-org/llama.cpp/pull/32132) | [72f4603c7c46b43fcec6d6761aeb488c4f382a64](https://github.com/ggml-org/llama.cpp/commit/72f4603c7c46b43fcec6d6761aeb488c4f382a64) |
| [ZDI-26-1077](https://www.zerodayinitiative.com/advisories/ZDI-26-1077/) | CVE-2026-131835 | [#32131](https://github.com/ggml-org/llama.cpp/pull/32131) | [cfb9d4b754616ca47d165fa1ff8a7a80c30847e3](https://github.com/ggml-org/llama.cpp/commit/cfb9d4b754616ca47d165fa1ff8a7a80c30847e3) |
| [ZDI-26-1076](https://www.zerodayinitiative.com/advisories/ZDI-26-1076/) | CVE-2026-131834 | [#32130](https://github.com/ggml-org/llama.cpp/pull/32130) | [08f49598c189d7fbf42bcbdc62ca3b3bf1758771](https://github.com/ggml-org/llama.cpp/commit/08f49598c189d7fbf42bcbdc62ca3b3bf1758771) |
| [ZDI-26-1075](https://www.zerodayinitiative.com/advisories/ZDI-26-1075/) | CVE-2026-131833 | [#26051](https://github.com/ggml-org/llama.cpp/pull/26051) | [298219f985b09d93df515ca708736665468ca827](https://github.com/ggml-org/llama.cpp/commit/298219f985b09d93df515ca708736665468ca827) |
| [ZDI-26-1074](https://www.zerodayinitiative.com/advisories/ZDI-26-1074/) | CVE-2026-131832 | [#24091](https://github.com/ggml-org/llama.cpp/pull/24091) | [e3ba22d6cc4dec84e59a909c7f96e1689c7384a9](https://github.com/ggml-org/llama.cpp/commit/e3ba22d6cc4dec84e59a909c7f96e1689c7384a9) |
| [ZDI-26-1073](https://www.zerodayinitiative.com/advisories/ZDI-26-1073/) | CVE-2026-131831 | [#29276](https://github.com/ggml-org/llama.cpp/pull/29276) | [73c941b11165cc0f7a36ba17380e79e8fe9797dc](https://github.com/ggml-org/llama.cpp/commit/73c941b11165cc0f7a36ba17380e79e8fe9797dc) |
| [ZDI-26-1072](https://www.zerodayinitiative.com/advisories/ZDI-26-1072/) | CVE-2026-131830 | [#27071](https://github.com/ggml-org/llama.cpp/pull/27071) | [6fed9f6ff7a603b124cb8c5864fca6ea879f9f99](https://github.com/ggml-org/llama.cpp/commit/6fed9f6ff7a603b124cb8c5864fca6ea879f9f99) |
| [ZDI-26-1071](https://www.zerodayinitiative.com/advisories/ZDI-26-1071/) | CVE-2026-131828 | [#31336](https://github.com/ggml-org/llama.cpp/pull/31336) | [cf24317bea431b807dc93319d74c61bed6e20aff](https://github.com/ggml-org/llama.cpp/commit/cf24317bea431b807dc93319d74c61bed6e20aff) |

[llama.cpp server options and metadata](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) describe build reporting, the sleep policy and API behavior. [Git ancestry test](https://git-scm.com/docs/git-merge-base) describes the commit check.

## Prepare the operator policy

Use a dedicated unprivileged account. Keep the checkout, policy, executable, model, their parent directories and dependent libraries under trusted administration. Prefer a reviewed standalone executable. The policy binds a specific binary hash to a reviewed source revision. This association relies on a trusted build record. An observational digest alone cannot establish its origin.

Set `JARVIS_DATA_DIR` consistently for the API and operator commands. It defaults to `~/jarvis/data/server`. Store the following template in `$JARVIS_DATA_DIR/host-inference.json` with mode 0600. Substitute the actual reviewed values. Placeholder hashes are deliberately invalid. Paths must be absolute, canonical and free of symlinks. Use a short data path because the Unix control socket has a 100-byte path limit.

```json
{
  "repo": "/srv/llama.cpp",
  "port": 8080,
  "default": "small",
  "profiles": [
    {
      "name": "small",
      "revision": "REVIEWED_40_HEX_COMMIT",
      "binary": "/srv/inference/llama-server",
      "binarySha256": "TRUSTED_64_HEX_SHA256",
      "model": "/srv/models/small.gguf",
      "modelSha256": "TRUSTED_64_HEX_SHA256",
      "context": 4096,
      "idleSeconds": 120,
      "ramMiB": 3072,
      "reserveMiB": 512,
      "diskReserveMiB": 256,
      "gpuLayers": 0,
      "vramMiB": 0
    }
  ]
}
```

Configure the JARVIS API with `JARVIS_PROVIDER=llamacpp` and `JARVIS_LLAMA_URL=http://127.0.0.1:8080` if using this server exclusively. Match the configured port. Leave `JARVIS_MODEL` unset to discover the current model alias. Use the same Unix account for the CLI and API to read the private socket. Treat code running under this account as trusted.

- Use single-file GGUF v2/v3 only. Set the peak RAM estimate using measured model, context cache and runtime requirements. RAM checks use the lesser of free host memory and process headroom when available. Disk space is checked on the model filesystem.
- For optional NVIDIA GPU 0 offload set both `gpuLayers` and `vramMiB` above zero. The supervisor requires the estimated VRAM plus 256 MiB free according to `/usr/bin/nvidia-smi`. Unknown readings block GPU admission. The sample CPU-only unit below intentionally hides GPU devices.
- The launcher checks the executable and model using streaming SHA-256 before each activation, confirms file metadata again before spawn and checks the active build suffix against the selected revision. It rejects unsupported flags or unknown builds. Status rechecks file identity, size and timestamps. Run a fresh audit for a complete rehash. A changed file produces a fault on inspection. Unload the process and investigate before starting again.
- A fixed argument list enforces loopback, offline mode, one slot, two threads, no web UI, no automatic vision projector and no chat-input special tokens. The child receives a minimal environment and private temporary working directory. A separate service sandbox is recommended for enforceable resource limits and filesystem isolation.

## Start, switch and recover

```sh
node scripts/host-inference.mjs digest /srv/inference/llama-server
node scripts/host-inference.mjs digest /srv/models/small.gguf
node scripts/host-inference.mjs audit small
node scripts/host-inference.mjs serve
```

Keep `serve` running. In a second terminal, use the following commands as needed. Add an independently verified second profile named `candidate` to the policy before starting the supervisor to exercise switching. Restart the supervisor after policy edits. A reload restarts the selected profile from the current in-memory policy.

```sh
node scripts/host-inference.mjs inspect
node scripts/host-inference.mjs switch candidate
node scripts/host-inference.mjs rollback
node scripts/host-inference.mjs unload
node scripts/host-inference.mjs reload
```

The private, owner-only control directory is `$JARVIS_DATA_DIR/host-inference`. No TCP control port is available. Wait for active chats to finish before changing profiles. A switch checks source ancestry and digests before stopping the old process, checks resources again once memory is released, and attempts to restore the last verified active profile if startup fails. The current and previous selections persist across restarts in `selection.json`. Rollback repeats all checks. A crash or failed verification never authorizes an unreviewed replacement. Stop with SIGINT or SIGTERM. If the host stopped abruptly, check for surviving processes before removing any stale control socket.

The native sleep timer frees model resources after the chosen idle interval. The next inference request wakes the model. The status probe uses `/props` to avoid waking it. Explicit unload instead stops the child until reload, switch or supervisor restart. If the host forbids Unix sockets, management fails closed and the ordinary diagnostic command remains available.

## Optional Linux isolation

Adapt the following CPU-only service to the installation, pre-create the writable control directory owned by the service account with mode 0700, and select an appropriate cgroup memory ceiling. This example assumes the operator account can read the reviewed files and the API uses the same data directory. Review effective enforcement on the host with `systemd-analyze security` and the service logs. Keep credentials and unrelated private data outside the service filesystem view.

```ini
[Unit]
Description=JARVIS local inference supervisor

[Service]
Type=simple
User=jarvis
Group=jarvis
WorkingDirectory=/opt/jarvis
Environment=JARVIS_DATA_DIR=/var/lib/jarvis
ExecStart=/usr/bin/node /opt/jarvis/scripts/host-inference.mjs serve
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/jarvis/host-inference
RestrictAddressFamilies=AF_UNIX AF_INET
IPAddressDeny=any
IPAddressAllow=localhost
CapabilityBoundingSet=
MemoryMax=5G
TasksMax=128
KillMode=control-group

[Install]
WantedBy=multi-user.target
```

[systemd execution settings](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) and [resource controls](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html) document the host requirements.

## Verification scope

The isolated tests create a temporary Git history and mutate temporary files. A real subprocess fixture exercises startup, bad build rejection, restore, sleep reporting, rollback and unload. Only the upstream ancestry verdict is supplied to the successful-launch fixture. A genuine nine-commit audit, GPU capacity check, idle memory release and real inference benchmark require the target checkout, reviewed binary, model and device. No real model was executed in these tests.
