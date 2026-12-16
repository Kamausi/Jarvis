# Compare a desktop or LAN model with JARVIS tasks

Use an already running OpenAI-compatible llama.cpp server that advertises its model at `/v1/models` and supports native tool calls. The evaluator talks directly to that server. Normal JARVIS chat uses its existing inference adapter. Running the comparison leaves your configured chat provider in place.

The evaluator submits four authored tasks per round. They check the exact project argument, a last-minute correction to the project name, answering without calling a tool, and producing a final answer from a returned lookup result. The lookup tool and its response are synthetic. No real project files or tools participate.

## Run the comparison

Set `JARVIS_LLAMA_URL` to the model service origin on the evaluation host. Its default is `http://127.0.0.1:8080`. Use the actual model ID advertised by that server. A separately configured private proxy can take its credential from `JARVIS_EVAL_API_KEY`.

```sh
npm run benchmark:models -- --model "$MODEL_ID" --runs 3
```

For the dense 5.93 GB Bonsai 2.5 27B PTQ1_0 weights running in the PrismML fork, record the declared packing and engine.

```sh
npm run benchmark:models -- --profile bonsai-2.5 --model "$MODEL_ID" --packing PTQ1_0 --engine prism --runs 3
```

For stock llama.cpp, use the Q2_0 file and supply the actual numeric build reported by your installed binary.

```sh
npm run benchmark:models -- --profile bonsai-2.5 --model "$MODEL_ID" --packing Q2_0 --engine stock --build "$LLAMA_BUILD_NUMBER" --runs 3
```

The evaluator checks the requested model ID both in discovery and on each completion. Engine family, binary build and packing come from the operator. An advertised alias alone cannot certify the weight file or binary. PrismML documents PTQ1_0 and PQ2_0 for its fork and stock Q2_0 from b11556. The 5.93 GB figure describes dense weights. Working memory includes the context cache, runtime buffers and the OS. [PrismML model card](https://huggingface.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF)

## Read the JSON report

Every task reports success or a grading failure, request latency, and available token counts. Separate fields report the server's decoding rate when supplied, and the average duration of successful tasks. A task that chooses the wrong tool skips the follow-up, so read the pass count alongside first-round and last-round timing. Repeating rounds measures behavior over these prompts on a running server. It does not establish cold-start time or thermal throttling. The settings are temperature zero, a 256-token reply limit and automatic tool selection. For machine-readable output, invoke `node scripts/evaluate-local-model.mjs` directly with the same arguments.

On Linux, an optional `--server-pid PID` with a loopback origin samples the chosen process's resident memory immediately before and after each task. These are point samples. Peak RSS, GPU memory and battery consumption require independent measurements.

Start with the model you already run. Your Chromebook can act as the interface. A comparison on a suitable desktop or LAN host provides evidence for changing model routing. Model weights and device benchmark results are separate from the source package.
