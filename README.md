# jeopardy

A classic Jeopardy game in one file. Open `index.html` in a browser.

- Editor: 1–6 named rounds of up to 8 categories x 5 clues, each with a 1–10 point multiplier, plus an optional named Final Jeopardy
- Each clue can have an image and an audio file (mp3, wav, ogg, m4a, aac, flac, opus, webm, aiff; playback depends on the browser)
- Teams, award and deduct points, manual score edits, undo (Ctrl/Cmd+Z), Daily Doubles with wagers, Duels, and a header Reset button with confirmation
- Games and media are saved in the browser (IndexedDB). Use Export/Import to back up or move a game, with its media embedded.

Keys while a clue is open: Esc closes it, Space plays or pauses audio, R reveals the answer.

Offline round/reset tests use Node.js and `jsdom` (test-only; the app has no dependencies):

```sh
NODE_PATH=/path/to/node_modules node --test tests/rounds.cjs
```
