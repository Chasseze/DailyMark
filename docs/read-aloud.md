# Read aloud with Qwen voices

DailyMark can read notes in a natural voice from Qwen (Alibaba Cloud Model
Studio, model `qwen3-tts-flash`) instead of the browser's built-in voice.

## How it works

1. The app strips Markdown from the note and packs whole sentences into pieces
   of at most 550 characters (Qwen takes 600 per request). The first piece is
   short so the voice starts quickly.
2. For each piece the app calls the `read-aloud` Edge Function with the text,
   the voice and the language. The function checks the signed-in user.
3. The function hashes model + voice + language + text. If
   `note-audio/<user id>/<hash>.wav` already exists it returns a signed URL and
   Qwen is not called. Otherwise it calls Qwen, saves the WAV there and returns
   a signed URL. The app also keeps signed URLs in memory for the session.
4. The app plays the pieces in order through one audio element and fetches the
   next piece while the current one plays.

Each user can only read and delete files in their own folder of the private
`note-audio` bucket; only the function (service role) writes there.

A daily allowance per user (`read_aloud_usage`, default 300,000 characters,
about $3 at $0.10 per 10,000 characters) stops a runaway client from spending.

## Setup

1. Create an Alibaba Cloud account and open Model Studio in the **Singapore
   (international)** region.
2. Create an API key there.
3. In Supabase → Edge Functions → Secrets, add `DASHSCOPE_API_KEY` with that key.
   Optional secrets:
   - `READ_ALOUD_DAILY_CHARS`: daily characters per user (default 300000).
   - `DASHSCOPE_BASE_URL`: overrides the workspace host set as `DEFAULT_BASE_URL`
     in the function. Use your own workspace's host,
     `https://<workspace id>.ap-southeast-1.maas.aliyuncs.com`, shown in Model
     Studio. The shared `dashscope-intl.aliyuncs.com` host refused a
     workspace key with `AccessDenied.Unpurchased`.
4. Apply the migration `20261219000100_read_aloud_audio.sql` (creates the
   bucket, its policies, the usage table and `read_aloud_reserve`).
5. Deploy the function: `supabase functions deploy read-aloud`.
6. In DailyMark, open Settings → Read aloud and pick **Natural voice**.

## Errors you may see

- "Qwen voices aren't set up yet": the `DASHSCOPE_API_KEY` secret is missing.
- "Qwen didn't accept the API key": the key is wrong or from another region.
- "Read aloud isn't ready on the server yet": the migration hasn't been applied.
- "Qwen voices aren't deployed yet": the function hasn't been deployed.
- "Today's read-aloud allowance is used up": the daily cap was reached.
