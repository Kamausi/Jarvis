# Desktop tool-call adapter experiment

This optional offline experiment uses explicitly selected JARVIS procedure examples to train a separate low-rank adapter. It predicts a short structured list of read calls. Predictions are scored as data and never executed. The workbench keeps its existing independent authorization, execution and promotion rules.

## Select and export evidence

In the local workbench, freeze distinct development jobs as **Synthesis example** and holdout jobs as **Held-out regression case**. Evaluate and promote the procedure. Open its authenticated detail response or inspect the workbench's case list to find the procedure ID, current revision, and individual job IDs. Use at least one example in each split. A meaningful assessment requires additional varied examples; a passing one-case holdout establishes a result only for that case.

```sh
node scripts/export-adapter-examples.mjs \
  --gateway http://127.0.0.1:3200 \
  --procedure "$PROCEDURE_ID" --revision "$PROCEDURE_REVISION" \
  --development "$DEVELOPMENT_JOB_IDS" --heldout "$HELDOUT_JOB_IDS" \
  --out /private/path/new-export
python3 runtime/adapters/experiment.py check --dataset /private/path/new-export
```

Pass comma-separated job IDs with no spaces. Use the actual gateway origin from the integrated launcher; its default port comes from `JARVIS_MCP_PORT`. Set the existing development token or `JARVIS_MCP_UI_TOKEN` in the environment. The exporter authenticates to a literal loopback address, checks the active revision and current tool contracts, enforces the original case splits, and writes a new private directory. The output contains the procedure title, input parameters, selected tool names and arguments, source job IDs, contract schemas and split checksums. It excludes captured tool replies, access tokens, server URLs and other job records. Selected input values and arguments can themselves contain private information.

Only the local planner's bounded note, document, project, task, status and time reads are eligible. Each selected call uses one configured server and a current read grant. Every argument must be a supported scalar. This exporter accepts literal reference arguments. Tool sets for held-out examples must already be represented in the selected development set, and each case must have a distinct input and expected action sequence. The export can be refused after evidence, policy, permission or capability changes.

## Train on installed weights

Use a desktop Python environment with compatible local PyTorch, Transformers, PEFT and safetensors installations. The script supports causal base models with `q_proj` and `v_proj` attention layers and a tokenizer with an EOS token. Supply an installed base-model directory with its matching tokenizer, config and safetensors weights.

```sh
python3 runtime/adapters/experiment.py train \
  --dataset /private/path/new-export --base /models/base-model \
  --out /private/path/new-adapter --epochs 1
```

Training reads the development split, masks labels on the prompt, and applies loss only to the expected structured answer and its EOS token. The optimizer updates LoRA parameters alone. Examples exceeding the model or experiment context limit are rejected. The default is one epoch with rank 8, alpha 16 and learning rate 0.0002. Training uses CUDA when available, otherwise CPU. Local-only loading, disabled remote model code, and safetensors are required. The adapter records a digest of the dataset manifest and the base snapshot. The original weights and JARVIS production configuration receive no writes.

## Evaluate and roll back

```sh
python3 runtime/adapters/experiment.py evaluate \
  --dataset /private/path/new-export --base /models/base-model \
  --adapter /private/path/new-adapter --new-tokens 160
```

Evaluation checks split integrity and overlap, the base snapshot digest and the adapter's provenance. It generates the unchanged base's responses first, attaches the adapter and runs the identical held-out prompts again using greedy decoding. The report includes per-case validity and exact matches for both. Eligibility requires matching every held-out tool and argument in order and gaining at least one match over baseline. Wrong-typed fields, extra fields, unapproved tools, malformed JSON, duplicate keys, and responses cut off at the token limit fail. The report contains no decoded private text. Eligibility records a comparison result. Deployment is a separate decision.

For an experiment-only comparison of a single held-out case:

```sh
export JARVIS_EXPERIMENT_ADAPTER=/private/path/new-adapter
python3 runtime/adapters/experiment.py predict --dataset /private/path/new-export --base /models/base-model --case 1
unset JARVIS_EXPERIMENT_ADAPTER
python3 runtime/adapters/experiment.py predict --dataset /private/path/new-export --base /models/base-model --case 1
```

The second command after unsetting the variable uses the base model. Both commands report the grade and leave production untouched. The automated integration checks use an authenticated local gateway and actual split files. They cover the grade rules, revoked permissions and the missing-dependency failure mode. No ML stack or model weights were available for a training or inference run in the release environment.
