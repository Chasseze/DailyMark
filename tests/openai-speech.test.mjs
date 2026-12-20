import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { synthesizeOpenAI } from "../supabase/functions/read-aloud/openai-speech.ts";

class Socket extends EventEmitter {
  sent = [];
  closed = false;
  send(message) { this.sent.push(JSON.parse(message)); }
  close() {
    this.closed = true;
    this.emit("close");
  }
  event(event) { this.emit("message", JSON.stringify(event)); }
}

test("reads sample text as data and wraps completed audio in mono 24 kHz WAV", async () => {
  const socket = new Socket();
  const text = "This is a fictional voice test.";
  const result = synthesizeOpenAI(socket, text);
  socket.event({ type: "session.created" });
  socket.event({ type: "session.created" });
  assert.equal(socket.sent.length, 1);
  const [{ type, response }] = socket.sent;
  assert.equal(type, "response.create");
  assert.equal(response.conversation, "none");
  assert.deepEqual(response.output_modalities, ["audio"]);
  assert.equal(response.input[0].content[0].text, text);
  assert.equal(response.audio.output.voice, "marin");
  socket.event({ type: "response.output_audio.delta", delta: "AQI=" });
  socket.event({ type: "response.output_audio.delta", delta: "AwQ=" });
  socket.event({ type: "response.done", response: { status: "completed" } });
  const wav = Buffer.from(await result);
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.subarray(8, 12).toString(), "WAVE");
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 4);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
  assert.equal(socket.closed, true);
});

test("does not return partial audio if generation fails", async () => {
  const socket = new Socket();
  const result = synthesizeOpenAI(socket, "Sample");
  socket.event({ type: "session.created" });
  socket.event({ type: "response.output_audio.delta", delta: "AQI=" });
  socket.event({ type: "response.done", response: { status: "incomplete" } });
  await assert.rejects(result);
  assert.equal(socket.closed, true);
});

test("times out and closes an unresponsive socket", async () => {
  const socket = new Socket();
  await assert.rejects(synthesizeOpenAI(socket, "Sample", 10));
  assert.equal(socket.closed, true);
});

test("rejects provider errors without copying remote details", async () => {
  const socket = new Socket();
  const result = synthesizeOpenAI(socket, "Sample");
  socket.event({ type: "error", error: { message: "upstream detail" } });
  await assert.rejects(result, { message: "OpenAI speech did not complete" });
  assert.equal(socket.closed, true);
});
