# JARVIS model registry

Open **Dashboard → Training Lab → Model registry**. Use **Examples** to explore six measured checkpoints without a connection. Use **Saved** for your own files. Only the **API host** tab can request live evaluations or change the recommendation in Agent Fleet. All three views use the same per-case comparison function as the specialist policy evaluator.

## Read a comparison

The upper bar shows the reference. The lower bar shows the checkpoint you selected. **Changed cases** lists one-based case numbers. **Lineage & measurements** shows the recorded parent chain, dataset fingerprint, hardware, latency and available memory measurements. The default comparison uses the parent when a matching run exists. You can also select another checkpoint evaluated on the same suite. Only runs with the same ordered suite digest and case count are comparable. The nearest neighbor in Checkpoint comparison may have similar weights and still produce worse answers.

| Reference | Candidate | Passes out of 160 | Gained | Lost |
|---|---|---:|---:|---:|
| MLP, epoch 1 | MLP, epoch 12 | 71 → 140 | 70 | 1 |
| MLP, epoch 12 | Theta direct decode | 140 → 133 | 2 | 9 |
| MLP, epoch 12 | Theta refinement | 140 → 136 | 3 | 7 |
| Theta direct decode | Theta refinement | 133 → 136 | 4 | 1 |
| Linear, early | Linear, later | 90 → 153 | 65 | 2 |

The MLP gained 69 correct classifications overall but stopped getting case 154 right. The refined Theta candidate lost case 34 versus direct decoding. Under the strict rule, a replacement must gain at least one case while retaining every prior pass. All five comparisons are held. These small, synthetic classification tasks do not measure chat ability.

To reproduce the measurements, follow [Theta setup](THETA-ENGINE.md) to obtain the original demo SafeTensors and the two decoded candidates. In that Python environment, run the following command with your local paths.

```sh
python -I -B scripts/registry-demo.py /path/to/demo-inputs /path/to/direct.safetensors /path/to/refined.safetensors > report.json
```

Case outcomes are reproducible for the checked examples. Timing and memory vary by machine. Peak RSS includes the Python process and PyTorch. Latency measures individual forward passes and classification after warmup. The shipped records are in [registry-cases.json](../runtime/theta/registry-cases.json).

## Register a checkpoint on this device

1. Open **Checkpoint comparison** directly below the registry. Choose **Inspect files**, **Compare examples**, or **Import JSON** and select a checkpoint.
2. Choose **Save to registry**. Enter a name, specialization, family, optional parent and optional RAM requirement. Choose **Save on device** to persist the entry.
3. Under **Saved**, select **Import benchmark** to attach a JSON file to that checkpoint. Confirm the filename and fingerprint. Select a previous run or another compatible checkpoint to inspect changes.
4. Use **Edit details** to correct labels or lineage. Reassign children before removing their parent. **Export saved** downloads a JSON snapshot for recordkeeping. The benchmark importer accepts individual reports only.

Saving writes selected metadata and per-case reports to this browser profile. Other users of that profile can read them. Signing out clears the current view. Use **Remove** to delete stored entries. Browser data removal can erase these records. No checkpoint bytes, embedding vectors, host credentials or active selections are stored in the device registry. The limit is 128 entries, 32 reports per entry and two million serialized characters in total. If browser storage is restricted, Examples remain available.

### Benchmark format

Replace both example hashes with the actual SHA-256 digests. The checkpoint ID is the lowercase hexadecimal hash of the model file. Hash the entire evaluation definition, including ordered inputs, expected answers and scoring rules, for the suite ID. Reuse it only for identical evaluations. Each character of `passed` corresponds to one case. Use `1` for a pass or `0` for a failure. Provide a UTC timestamp, a nonnegative latency in milliseconds and either peak process RSS in MiB or `null`. A report must fit in 64 KiB and contain 1 to 8,192 cases.

```json
{
  "format": "jarvis.registry.report.v1",
  "checkpointId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "report": {
    "suite": "Example validation set",
    "suiteHash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "passed": "1011",
    "p95Ms": 12.4,
    "peakMiB": null,
    "hardware": "Desktop CPU",
    "at": "2026-12-10T10:00:00Z"
  }
}
```

Imported identifiers, ancestry and scores are user-supplied claims. Matching a hash string does not authenticate an evaluation. The API has no mechanism for approving a model from a device report.

## Review local host models

Follow the [host configuration and API guide](MODEL-REGISTRY-HOST.md) on a machine running the updated JARVIS server. In that connected app, choose **API host → Read host registry → Evaluate**. Compare the results, then choose **Replay & recommend** to confirm. JARVIS reruns the candidate and any current baseline. A replay must reproduce the reviewed outcomes. A first baseline needs at least one pass on four synthetic tasks. A replacement must improve with zero lost cases. If a later evaluation loses a protected pass or cannot reach a selected route, JARVIS restores the previous eligible recommendation or clears it. **Roll back** manually restores a previous eligible choice when available.

Under **Agent Fleet → Delegate to a specialist → Model recommendation**, select **Read recommendation** to see the result and timestamp. The selection is advisory. This action does not change chat routing or install, replace or retrain a model. Reevaluate after changing a model behind an existing alias. The private static site runs Examples and Saved independently of the local API.

## Development checks

After changing registry or Theta browser sources, run `python3 scripts/build-theta-ui.py` to refresh all three portable HTML files. Run `node --test test/registry-client.test.js test/model-registry-api.test.js` for the client and loopback API checks, and use the Theta Python environment to run `python -B -m unittest discover -s tests -p test_registry_demo.py`.
