# jeopardy

A classic Jeopardy game in one file. Open `index.html` in a browser.

- Editor: two rounds of up to 8 categories x 5 clues (Round 1 is worth 100-500, Double Jeopardy 200-1000), plus Final Jeopardy
- Each clue can have an image and an audio file (mp3, wav, ogg, m4a, aac, flac, opus, webm, aiff; playback depends on the browser)
- Teams, award and deduct points, manual score edits, undo (Ctrl/Cmd+Z), Daily Doubles with wagers
- Games and media are saved in the browser (IndexedDB). Use Export/Import to back up or move a game, with its media embedded.

Keys while a clue is open: Esc closes it, Space plays or pauses audio, R reveals the answer.
