# Browser training lab

Open **Training Lab → Browser task lab** or the hosted `/browser-lab.html` page. The environment runs in the browser, works without a model service, and ships the same HTML and module with the private site and the local app. It uses two synthetic projects with similarly named notes and tasks. No real project records enter the lab.

## Perform a task

Select a scenario and a seed, then start a new run. Choose a project, open a record, edit its value and save. For seed 17 the note-pinning scenario asks for the **Release checklist** in **Orchid**. The similarly named **Release notes** is a separate record.

| Scenario | Independently checked outcome |
| --- | --- |
| Pin a note | Pin the requested checklist in the named project and preserve every other record. |
| Triage a task | Move the requested release task into review in the named project. |
| Handle a changed request | Opening the target causes an external revision and updates the goal. Read the updated revision and save the new status. A stale save is rejected. Reopening the target or choosing **Reload record** reads its latest revision. |

A corrected edit to the wrong record still counts as collateral damage. The evaluator checks final state, the untouched records and the recovery condition separately. It does not reward a particular mouse path or a model's claim of success. Up to 64 actions are allowed per run. The seed selects among a deliberately small set of project assignments. This authored environment is an exercise for constrained browser decisions.

## Observe, export and replay

**Accessible observation and trace** exposes the current goal, open record and revision, and visible named controls. The trace records the exact typed actions, outcome, and a chained SHA-256 receipt containing the state digest before and after each action. Reloading the page reconstructs the previous session from the browser's local storage. **Export trace** saves JSON. **Replay a trace** works locally and applies the imported actions against a newly constructed copy of the scenario, checks every receipt and independently recomputes the score. Invalid imports leave the current run available.

The receipts detect inconsistent edits, corruption and stale event sequences. They are reproducibility checks. Someone able to produce a whole new legal trace can also calculate its hashes. The browser lab has no outbound request, shell, arbitrary URL, or script-execution action.

## Exercise the benchmark

The included reference policy reads the visible goal and accessibility observation, just as a local model can. Run the three tasks with a shared seed and print a JSON report including actions, elapsed time, collateral edits, stale-write rejection, recovery and replayable traces.

```sh
node scripts/evaluate-browser-lab.mjs --seed 17
```

To measure an installed model on the same machine, use a loopback OpenAI-compatible chat completions service and its exact model identifier.

```sh
node scripts/evaluate-browser-lab.mjs --model-url http://127.0.0.1:8080 --model your-local-model-id --seed 17 --max-steps 16
```

The CLI sends only synthetic visible state and numbered controls. The local model can select one visible control per turn. An invalid selection fails that scenario without performing an action. An unreachable local server appears as an error in the scenario's report. The browser lab and reference policy operate independently of this optional network call.

`node --test test/friday-browser-lab.test.js` tests four seeds across all three scenarios, stale-write recovery, off-target changes, replay corruption and invalid model actions. Across these 12 reference-policy episodes, all 12 reached their target, with four actions per note/task episode and five per changed-request episode. This measures the reference policy on the authored tasks. Evaluation with actual model weights or unrelated websites requires separate measurements.
