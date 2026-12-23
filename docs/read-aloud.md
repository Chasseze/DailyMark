# Read aloud with natural voices

DailyMark can read notes in a natural voice instead of the browser's built-in
voice. The voice comes from Google Cloud Text-to-Speech (Chirp 3 HD voices) by
default. Qwen (Alibaba Model Studio, `qwen3-tts-flash`) is kept as an option.

## How it works

1. The app strips Markdown from the note and packs whole sentences into pieces
   of at most 550 characters. The first piece is short so the voice starts
   quickly.
2. For each piece the app calls the `read-aloud` Edge Function with the text,
   the voice and the language. The function checks the signed-in user.
3. The function hashes provider + voice + language + text. If
   `note-audio/<user id>/<hash>.wav` already exists it returns a signed URL and
   the voice service is not called. Otherwise it calls the service, saves the
   WAV there and returns a signed URL. The app also keeps signed URLs in memory
   for the session.
4. The app plays the pieces in order through one audio element and fetches the
   next piece while the current one plays. If the natural voice can't be used,
   the rest of the note is read with the device voice.

Each user can only read and delete files in their own folder of the private
`note-audio` bucket; only the function (service role) writes there.

A daily allowance per user (`read_aloud_usage`, default 300,000 characters)
stops a runaway client from spending. Google's Chirp 3 HD voices are free for
the first 1 million characters a month, then $30 per million.

## Setup (Google, the default)

If the Google key path returns 403 PERMISSION_DENIED, use the documented
[Cloud Text-to-Speech OAuth authentication](https://docs.cloud.google.com/text-to-speech/docs/authentication).
This branch supports a dedicated service account. Google recommends workload
identity federation for external workloads when available. For a Supabase
deployment without that setup, a dedicated service-account JSON credential is
a supported alternative, with long-lived key handling risks.

1. Select the Google Cloud project dedicated to DailyMark. Confirm it has active
   billing and Cloud Text-to-Speech API enabled.
2. In IAM & Admin → Service Accounts, create a dedicated identity for DailyMark
   narration. Limit its permissions to those needed to consume the speech API
   on that project, including Service Usage Consumer for the quota project;
   do not assign Owner or Editor permissions. Follow the project administrator's
   policies; do not bypass restrictions on credential creation.
3. If a service-account JSON key is permitted, create one and store the entire
   JSON directly in the existing private Supabase project's Edge Functions →
   Secrets, under `GOOGLE_TTS_SERVICE_ACCOUNT_JSON`. Never paste the JSON into
   chat, commit it, or put it in Vite client variables. Restrict access and
   rotate or revoke the key if it is no longer needed.
4. Deploy the updated `read-aloud` function to a test project. The OAuth secret
   takes precedence over the existing `GOOGLE_TTS_API_KEY`; when no OAuth secret
   is present the existing key behavior is unchanged. OAuth failures do not
   silently retry the API key. Device voice fallback remains available.
5. In Settings → Read aloud, select **Natural voice** and click **Hear a
   sample**. Confirm the Edge Function returns 200 and no fallback warning
   appears before rolling out to production. A configured-secret health check
   does not prove authentication works.

The server uses a short-lived OAuth access token and reuses it until shortly
before expiry. It never returns the token or the service-account key to the app.
The original per-user character cap and private audio cache remain unchanged.
Review a spending limit before enabling live synthesis.

Optional secrets:

- `READ_ALOUD_DAILY_CHARS`: daily characters per user (default 300000).
- `READ_ALOUD_PROVIDER`: `google` (default) or `qwen`.

## Qwen (optional)

Set `READ_ALOUD_PROVIDER=qwen` and `DASHSCOPE_API_KEY` (a Singapore-region
Model Studio key). The function calls the workspace host in `QWEN_BASE_URL`;
`DASHSCOPE_BASE_URL` overrides it. The account must be allowed to use
`qwen3-tts-flash`, or every call fails with `AccessDenied.Unpurchased`.

## Errors

The function logs the service's own error code and message (never the key or
the text): look for `google_tts_error` or `qwen_error` in the function logs.

- "Natural voices aren't set up yet": the key secret is missing.
- "Could not obtain Google service-account access": check the service-account configuration and validity of the credential.
- "Google didn't accept the request": verify active billing, enabled API, project permissions, and credential restrictions.
- "Read aloud isn't ready on the server yet": the migration hasn't been applied.
- "Today's read-aloud allowance is used up": the daily cap was reached.
