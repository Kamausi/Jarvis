# Android screenshot action review

Open **Operations → Device → Android action review** on the authenticated Node-served dashboard. Choose a screenshot, describe the desired action, and select **Propose next action**. The app overlays the predicted point on the exact selected image. Editing the goal, selecting a new frame or changing accounts invalidates a pending result.

For a screenshot you selected, review the proposed action, perform the step on the phone, and select a fresh screenshot to compare. The app marks a result as human-verified only when you confirm it. A new image or a model claim that a task is complete does not establish success. Local OCR continues to work as a separate option.

## Configure the model

Start an operator-controlled, OpenAI-compatible multimodal service and set the following on the JARVIS Node host. Set the model to the exact model ID advertised and returned by your service. A GGUF deployment needs an engine that supports this model and its matching vision projection. Weights for a text-only model cannot process the screenshot.

```sh
export JARVIS_GUI_ORIGIN=http://127.0.0.1:8000
export JARVIS_GUI_MODEL=microsoft/Sico-GUI-0.8B
npm run start:integrated
```

The adapter supports loopback and private LAN origins. A configured LAN model receives the submitted task and image. If the inference service requires a bearer key, set `JARVIS_GUI_KEY` on the host. The client reconstructs up to 1024 pixels on the longest side, sends RGB samples and excludes file metadata. The Node host verifies the dimensions and prepares a fresh PNG. The model emits one Sico action in an XML tag. JARVIS checks the model name, completion status, field types, and normalized 0–1000 coordinates. Coordinates on a selected screenshot refer to that image and its orientation. Inspection results and reasoning text from the model do not grant device permissions.

Microsoft documents the model on vLLM with a vision input. Its model family includes 0.8B and 2B checkpoints. JARVIS sends a task, screenshot and any verified practice history using the published chat format, with an instruction tailored to its review interface. A multimodal llama.cpp server can be tested using the same interface after the operator loads a compatible community GGUF and vision projector. [Microsoft model card](https://huggingface.co/microsoft/Sico-GUI-0.8B) · [2B model card](https://huggingface.co/microsoft/Sico-GUI-2B) · [Upstream action format](https://github.com/microsoft/Sico/blob/main/evolution/model-evolver/sico-gui/prompts/system.j2)

## Execute and verify a real Android practice action

Build and install the current JARVIS Android client on a local test emulator or USB-connected test phone and make Google's `adb` executable available on the Node host. Set `JARVIS_GUI_DEVICE` to its exact serial before starting JARVIS. For example, use `emulator-5554` if that is the serial shown on your machine. [Android build instructions](FRIDAY-ANDROID.md)

1. Select **Open Android practice**. Android opens a dedicated JARVIS activity containing a disposable note. The dashboard displays a capture drawn from that activity's own view.
2. Choose **Propose next action**. Inspect the point, then select **Approve click in practice**. The host reads the foreground screen again, checks the session, image and revision, and submits the inspected point to the activity.
3. Android checks focus, the expected revision and the actual button bounds before applying the action. JARVIS verifies the new revision and the expected note state. Repeat once to pin the note and inspect the result. Touching the activity yourself can invalidate a pending suggestion. **Inspect Android state** retrieves the current frame.
4. **Leave practice** releases the JARVIS reservation. To start a fresh two-step task after completing it, leave practice, close the Android practice activity using Back, then open it again.

The practice activity accepts only its own note button. Its sender must hold Android's privileged `android.permission.DUMP` permission. It has no generic input injection, external-app launch, text entry or shell command surface. The reservation is held for one authenticated user and expires after five minutes of inactivity. A lost approval response requires a fresh inspection; repeating an old approval cannot apply a second click. Practice data is disposable. The release's Android implementation was checked at source and Android-project composition level; its APK and real-device behavior still require an Android SDK and emulator or device.

## Compare the 0.8B and 2B services

To measure two installed model/runtime combinations with identical cases, run the command below. The four fixtures cover two target positions, a pin action with nearby distractors, and a short answer about visible state. The paired runner alternates call order, grades the click against a labeled target rectangle or an answer against the expected word, and reports response validity and whole-request latency. It performs zero device actions.

```sh
node scripts/compare-gui-models.mjs \
  --first-origin http://127.0.0.1:8000 --first-model microsoft/Sico-GUI-0.8B \
  --second-origin http://127.0.0.1:8001 --second-model microsoft/Sico-GUI-2B \
  --runs 3
```

Alternatively supply the advertised model IDs for your vLLM and llama.cpp deployments. Optional keys come from `JARVIS_GUI_FIRST_KEY` and `JARVIS_GUI_SECOND_KEY`. These are small synthetic screen-grounding cases, separate from AndroidWorld and end-to-end Pixel testing. This release exercised the API, emulator subprocess protocol, stale state rejection and paired evaluation using local fixtures. It produced no measurements for actual Sico weights, community quantization quality, physical Android usage or device latency.
