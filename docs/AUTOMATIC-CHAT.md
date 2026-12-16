# Automatic skills in Chat

Open **Chat** and ask **“How much is 18 × 24 and show my tasks”**. JARVIS answers both parts in one reply. The existing Setup & Skills menu is for managing optional local components. None of these lookups requires a skill switch.

## Continue a question

| First message | Follow-up | What happens |
|---|---|---|
| What's the weather? | Toronto | Chat looks up Toronto. You can then ask “What about tomorrow?” |
| Weather in London tomorrow | London, ON | The lookup uses Ontario and keeps the day you requested. |
| What's 18 × 24? | Divide that by 6 | Chat calculates 72. You can continue with “Add 5 to that”. |
| Check my calendar | Tomorrow? | The connected host checks tomorrow's schedule. |
| Check my calendar and weather in Toronto | What about tomorrow? | Chat asks which request you meant. “Both” checks both for tomorrow. |

For the next question, the tab can reuse a city, the day, the previous arithmetic expression or the fact that you asked for your calendar. These details come from your request. It never reads them from a model answer or event title. The context expires after five minutes and clears when you change topics, change accounts, stop the request or start a new chat. Recognized short city answers work immediately. For an unfamiliar city, Chat may ask you to confirm the name before sending it to Open-Meteo. A complete question such as “Weather in Halifax, Canada” works without a prior message.

Select **Stop response** to cancel a pending lookup or reply. Chat discards late results. You can start your next question immediately. Once you confirm a task change, the save runs to completion.

## Review a task in Chat

- Ask **“Add a task to check the microphone”** and review the title and destination. Tap **Add task** to save or **Cancel** to leave the list unchanged.
- Ask **“Mark check the microphone as done”** or **“Reopen task check the microphone”**. Confirm the proposed change. Only one task with an exact title match is eligible. Capitalization does not matter.
- Check **Tasks** or ask **“Show my tasks”**. The list shows open items. Requests to delete, schedule or modify several tasks at once do not run through these controls.

Task previews expire in five minutes. A new message replaces an unanswered preview. A model response or text saying “yes” cannot approve it. The website uses the same local browser storage as Tasks. A connected host uses its own workspace and checks the revision before saving. The lists stay separate and do not automatically merge. Disconnecting restores the device list. A changed list or failed save requires a fresh review.

## What you can ask

| Example | Private website or portable HTML | Connected JARVIS API host |
|---|---|---|
| How much is 18 × 24? | Basic arithmetic | Same |
| Convert 72°F to Celsius | Temperature, distance, mass, speed, duration and metric volume | Same |
| What time is it? | Device date and time | Host-configured date and time |
| Show my tasks | First ten open tasks on this device | First ten open tasks in your workspace |
| Summarize my workspace | Local task counts | Workspace revision, task and message counts |
| What model is running? | Reports connection state | Checks the inference service |
| What's the weather in Toronto? | Online city forecast | Online city forecast |
| Which model does the registry recommend? | Requires host | Owner's verified recommendation, if available |
| Search my saved research for local inference | Requires host | Up to three matching saved sources |
| What's on my calendar tomorrow? | Requires host | Primary Google calendar, today or tomorrow |
| How many unread emails do I have? | Requires host | Unread message count in the Gmail inbox |

Weather uses [Open-Meteo](https://open-meteo.com/en/docs). The client or host sends a city name for geocoding and city coordinates for the forecast. It does not request GPS access. Include the city and optionally a province or country in the question. The forecast covers today or tomorrow, in Celsius.

The website does not run the Node service. To use server tools, follow the [local server instructions](../README.md) and open Chat at the server's own address. Keep the JARVIS account token and any Google client secret out of chat. The clock uses `JARVIS_CHAT_TIME_ZONE`, then `JARVIS_GOOGLE_TIME_ZONE`, then `America/Toronto`. Calendar boundaries use the Google time zone.

For Google services, the operator sets up the [OAuth client](CHAT-GOOGLE.md) once. Try **“What's the weather in Toronto and do I have meetings today?”**. A missing Google grant produces a connection link within the reply. Leave that Chat tab open, finish consent in the same browser and return. Chat resumes the question without requiring you to type it again. A separate service can require separate consent. **Stop waiting** stops automatic retry. Close the Google tab to abandon unfinished consent. To remove access, go to **Customize → Calendar** or **Customize → Email** on the host and select Disconnect.

## How execution works

- For a recognized follow-up, Chat builds a complete question from the previous typed parameters. The authenticated `/api/assistant` and `/api/assistant/stream` routes classify the current message with a small local vocabulary of related concepts and cosine scores. A short, direct request can select up to three distinct reads. A saved-research search runs alone. Messages over 512 characters and unrecognized prompts follow ordinary chat. The classifier can miss unusual phrasing.
- The server decides what can run and binds arguments from the current question. A file, memory passage, previous response or model cannot grant a new capability. The browser uses the same classifier for local answers when disconnected.
- For generation with a compatible host-local [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md) or [Ollama](https://docs.ollama.com/capabilities/tool-calling) model, the server supplies only selected schemas. It validates every call, returns evidence to the model and limits each attempt to three reads and four rounds. Without generation or a usable tool response, the handlers can answer directly. Lookups never grant permission to edit records, send mail, install packages or invoke arbitrary MCP tools.
- Task requests are parsed in the browser and checked separately from the model. Confirmed host changes use the authenticated workspace API.
- The event stream carries brief progress labels, final answer text and completion metadata. A separate authorization event can prompt an inline connection. For skill requests, the server buffers intermediate model output and checks the answer before streaming it. Direct replies can arrive in a single chunk.
- The API returns Google results directly, including mixed requests, without sending the answers to a model. Other read-only results can reach the configured model on the same host. They are excluded from LAN model routes. Matched questions and replies remain visible in this tab, but the chat client omits them from saved history and subsequent prompts. Ordinary chat keeps its prior history and routing behavior.

## Verification

Run `node --test test/chat-*.test.js` from the project root. Tests cover routing, multi-part requests, malformed tool calls, access boundaries, cancellation, authorization, automatic resumption and output filtering. Provider fixtures simulate model and Google responses without personal credentials. After changing the chat client or styles, run `python3 scripts/build-theta-ui.py` to synchronize all three HTML entry points.
