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

1. In the Google Cloud console, pick or create a project with billing on.
2. Enable the **Cloud Text-to-Speech API** for that project.
3. Under APIs & Services → Credentials, create an API key and restrict it to
   the Cloud Text-to-Speech API.
4. In Supabase → Edge Functions → Secrets, add `GOOGLE_TTS_API_KEY` with that
   key. Never paste the key into a chat or commit it.
5. In DailyMark, open Settings → Read aloud and pick **Natural voice**.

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
- "Google didn't accept the request": the key is wrong, restricted to another
  API, or the Text-to-Speech API isn't enabled.
- "Read aloud isn't ready on the server yet": the migration hasn't been applied.
- "Today's read-aloud allowance is used up": the daily cap was reached.
