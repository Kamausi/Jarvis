# Calendar and unread mail in JARVIS chat

Ask **“What’s on my calendar tomorrow?”** or **“How many unread emails are in my inbox?”** in Chat on a connected JARVIS API host. The first request for a Google service shows an inline connection option. Choose your account and authorize the requested read. Return to the original tab to see the result. Declining access leaves that service disconnected.

The JARVIS host reads at most ten titles and start times on the primary Google calendar for today or tomorrow. It expands recurring events and flags additional results. Day boundaries follow the configured time zone, including daylight saving changes. The Gmail lookup reads only the unread message count of the Inbox label. The handlers cannot write events, open email, change labels, or send messages.

## Host configuration

The private static dashboard alone has no OAuth server. Other skills remain available without Google. To enable these two optional services on the Node host, the operator completes the following once.

1. In a Google Cloud project, enable Google Calendar API and Gmail API as needed. Configure the OAuth consent screen and add test users if the app is in testing.
2. Create a **Web application** OAuth client. Register exactly one callback matching the origin used to open JARVIS, followed by `/api/chat/google/callback`. The local example below uses port 3000. A phone accessing a different machine needs its actual HTTPS origin. A reverse proxy must preserve the public Host header.
3. Supply these variables to the server process. Keep the secret in the server environment or its secret manager. Do not place it in HTML, browser storage, source code or chat. Start or restart the same authenticated JARVIS API host used for chat. The example assumes an existing [JARVIS server configuration](../README.md).

```sh
export JARVIS_GOOGLE_CLIENT_ID='<web application client ID>'
export JARVIS_GOOGLE_CLIENT_SECRET='<web application client secret>'
export JARVIS_GOOGLE_REDIRECT_URI='http://127.0.0.1:3000/api/chat/google/callback'
export JARVIS_GOOGLE_TIME_ZONE='America/Toronto'
npm start
```

HTTP callbacks are limited to loopback. The optional time zone defaults to America/Toronto. Invalid settings leave Google sign-in unavailable without blocking JARVIS startup. Google may require app verification for wider distribution.

| Request | OAuth permission | Data requested by JARVIS |
|---|---|---|
| Calendar | `calendar.events.readonly` | Event summary, start date or time and pagination indicator |
| Unread mail | `gmail.metadata` | `messagesUnread` for the INBOX label |

Google grants permission to read email metadata more broadly than this count. The connector never requests message lists, headers, bodies or attachments. Calendar event titles are untrusted text and may be sensitive. The JARVIS chat client displays these lookups in the active tab and excludes them from saved history and later prompts. The host formats the answer directly. Calendar and inbox results stay out of model prompts, even when the question asks for additional lookups. Use a single-user development host only for a trusted individual. The development token represents one shared JARVIS user.

## Connection lifetime and disconnection

Authorization uses a single-use state, S256 PKCE, and a five-minute browser binding. The chat client binds the request via authenticated `GET /api/chat/google/status?kind=calendar` with the `X-Jarvis-OAuth-State` header before opening the link. The callback requires the matching HttpOnly cookie. Status polling then needs only the original JARVIS bearer token. Use the same browser and host throughout sign-in.

Access tokens stay in memory on that API process for up to one hour or until provider expiry, whichever comes first, with a 15-second safety margin. No refresh token is requested. A server restart clears the connections. Deployments with several API processes need sticky routing. Closing the chat tab alone does not revoke the grant.

An authenticated `DELETE /api/chat/google?kind=calendar` or `DELETE /api/chat/google?kind=mail` cancels pending authorization, forgets the corresponding token and requests revocation at Google. The response reports `revoked` as true for confirmed remote revocation, false for failure or null when no token remained. Google can revoke other scopes associated with the same grant. To remove residual access, use [Google Account connections](https://myaccount.google.com/connections).

## Verification and references

Run `node --test test/chat-google.test.js` with the project's supported Node version. The tests use a loopback API and injected provider responses. They do not connect an actual Google account.

- [Google OAuth for web applications](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google OAuth best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices)
- [Calendar event list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list)
- [Gmail label lookup](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/get)
- [Gmail scope descriptions](https://developers.google.com/workspace/gmail/api/auth/scopes)
