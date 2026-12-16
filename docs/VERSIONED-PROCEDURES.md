# Versioned procedures in the JARVIS workbench

The local workbench turns successful tool calls into reusable procedures. A registered procedure records its project, versions, dependencies, failure evidence, frozen reference jobs and activation history. The existing checkpointed worker runs an active version against configured MCP servers. The gateway authenticates every procedure operation with its access token.

## Learn a procedure

1. Start the integrated JARVIS launcher with its configured MCP connection and token. Open `/workbench/`, connect in **Setup center**, and open **Agent tasks**. Use a tool expressly listed as read-only in your local gateway configuration and advertised as read-only by the MCP server.
2. Run a task using the task composer. Select its completed job in the queue, open **Versioned procedures**, and enter its project name. To parameterize an observed call, enter an input object such as `{"query":"ice"}` when a step used `{"subject":"ice"}`. Click **Create from selected job**. You can supply a failed baseline job ID for comparison. The failed job stays in the execution log.
3. Run the same task for a different input, select the completed job, and enter that input. Choose **Held-out regression case**, then **Add selected successful job as a case**. Use **Synthesis example** for observations the compiler may use to infer bindings. Frozen cases cannot be overwritten. Held-out runs stay outside automatic synthesis. Use a separate reference with different call arguments to test whether a binding generalizes.
4. Click **Infer correction** to produce a candidate using the synthesis examples. The compiler can bind named input fields and retain the observed call sequence. Alternatively, edit the bounded specification by hand and choose **Save edited candidate**. The workbench permits three revisions after the first version. The dependency graph is validated and the worker executes a topological order serially.
5. Click **Evaluate revision**. The gateway binds each frozen input, compiles the graph, and compares the resulting tool names, server IDs, arguments, verification predicates and order with the observed reference. It displays the baseline and candidate case results. Evaluation makes zero live tool calls. A replacement must pass every case, improve the count over its baseline, and pass a held-out job exhibiting distinct calls or arguments. A parameterized initial revision also needs a distinct held-out job. A fixed initial procedure can be registered from one observed read-only trace.
6. Choose **Promote revision** and **Run active version**. Promotion fetches the current tool contracts. Live execution rechecks the project policy, active procedure, server, read-only permission and advertised schema before each step. The queue displays the resulting job and step outcomes. For a field-level check, a read step can specify `"verify":{"pointer":"/found","equals":true}` to test the tool's structured response. A mismatch fails the job, including when the MCP server reports a successful call.

## Policy changes and recovery

**Record project policy change** increments the policy version for that project. Existing procedure versions keep their evidence. New steps stop until the operator registers a fresh procedure using reference jobs that began after the change. A change to a required origin, configured credential source, read permission or advertised schema also blocks reuse. Capture fresh traces under the new contract. Adding a frozen case to an existing procedure requires another evaluation before its next run.

**Roll back to revision** restores a previously promoted version after rechecking current policy, tool contracts and frozen cases. If newer cases expose failures in that version, rollback restricts execution to the exact inputs of the reference cases it still passes. The previous promotion and its original source evidence remain available.

The existing worker saves a step before invoking its tool and saves successful observations afterward. A gateway restart marks in-flight jobs interrupted. The operator can review checkpointed results and explicitly resume an uncertain operation. Each new procedure step is read-only. Ordinary jobs continue to use their existing independent approval rules for mutations, and a separate allowlisted read step can check the resulting state.

## What the measurements establish

A passing replay means the compiled procedure reconstructs the accepted tool-call traces on the recorded inputs. Live postconditions verify individual results. Generalization to other inputs, natural-language task quality, recovery of an external service, or a gain in model accuracy needs separate measurements. The correction engine infers named inputs from structured examples. It does not fine-tune model weights or execute generated programs.

The implementation uses ideas from [ReAgent](https://arxiv.org/abs/2612.02795), [Code as Orchestration](https://arxiv.org/abs/2612.03504), and [Continual Orchestration Bench](https://arxiv.org/abs/2612.00604). Their research scores describe their original experiments.
