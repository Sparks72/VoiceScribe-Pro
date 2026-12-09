# VoiceScribe Pro

Dictate or import a document — then polish, summarize, simplify or translate it. A single HTML page plus a tiny local proxy (`proxy.js`, no npm install) that keeps your API keys out of the browser.

---

## Features

- **Dictate** with four speech engines: Web Speech (free, no key), OpenAI Realtime (live, most accurate), Groq Whisper and Gemini (chunk-based)
- **Import documents**: Word (.docx), PDF and text files — drag & drop or *Choose a file…*. Long documents are handled in parts.
- **Polish**: fixes punctuation, grammar and paragraphs (optionally with emojis), keeps your language
- **Summarize**: short, standard or detailed; optionally straight into another language
- **Simplify**: rewrites a summary in plain words for non-experts — medical and technical terms explained in brackets
- **Translate**: the whole text or just the summary — DeepL, Claude, OpenAI, Groq or any model you choose
- **Save**: copy, Word (.docx), text or SRT subtitles; **History** keeps your last 30 texts
- Newcomer-friendly layout with a welcome guide and a built-in Help window
- Live cost estimate for the API calls of the session

---

## Getting started

1. Download **`voicescribe-with-server.html`** and **`proxy.js`** into the same folder.
2. Create a file called **`.env`** in that folder with the keys you have (all are optional — see below):
   ```
   OPENAI_API_KEY=sk-...
   ANTHROPIC_API_KEY=sk-ant-...
   GEMINI_API_KEY=...
   GROQ_API_KEY=gsk_...
   DEEPL_API_KEY=...
   ```
3. Run `node proxy.js` (Node.js 18 or newer, nothing to install).
4. Open **http://localhost:3010** in Chrome or Edge.

The proxy window shows the last 4 characters of every key it found, so you can compare them with your provider dashboards. To change a key, edit `.env` and restart the proxy.

```
node proxy.js          # default port 3010
node proxy.js 8080     # custom port
```

---

## API keys

Keys live **only in `.env`** next to `proxy.js` (or in your Windows environment variables, if a key is not in `.env`). The browser never sees or stores them: the proxy adds them to each request. For OpenAI Realtime the proxy fetches a 10-minute session key, so the real key never reaches the page.

| Key in `.env` | Used for | Get a key |
|---|---|---|
| `OPENAI_API_KEY` | OpenAI Realtime dictation, AI models, translation | [platform.openai.com](https://platform.openai.com) |
| `ANTHROPIC_API_KEY` | Claude for Polish, Summarize, Simplify, translation | [console.anthropic.com](https://console.anthropic.com) |
| `GEMINI_API_KEY` | Gemini dictation and AI models | [aistudio.google.com](https://aistudio.google.com) |
| `GROQ_API_KEY` | Groq Whisper dictation, AI models, translation | [console.groq.com](https://console.groq.com) |
| `DEEPL_API_KEY` | DeepL translation (best quality) | [deepl.com/pro#developer](https://www.deepl.com/pro#developer) |
| `GROK_API_KEY`, `DEEPSEEK_API_KEY` | extra AI models | x.ai / deepseek.com |

Without any key you can still dictate with **Web Speech**, import documents, edit, export and use History.

> **Never upload `.env`.** The `.gitignore` in this repository keeps it out of Git.

---

## Using VoiceScribe

1. **Get your text** — press *Start dictating* (or Space) and speak, or switch to *Import a document*. Under *Speech engine & language* choose the language you speak and the engine.
2. **Your text** — type and correct in the editor at any time. *Edit* pauses a running dictation; *Auto punctuation* can be switched off if you dictate punctuation yourself.
3. **Work with your text** — choose an AI model, then *Polish*, *Summarize* (the summary window offers *Simplify*, *Translate*, *Word* and *→ Editor*), *Translate* or save it.

Polish and Translate can be undone with `Ctrl+Z` in the editor. The ❔ Help button explains everything in the app.

### Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` | Start / stop dictation (when not typing) |
| `Esc` | Stop |
| `Ctrl+O` | Import a document |
| `Ctrl+K` | Clear the editor |
| `Ctrl+,` | Settings |

### Voice commands while dictating

`full stop` · `comma` · `question mark` · `exclamation` · `dash` · `colon` · `new line` · `new paragraph` · `delete`

---

## The local proxy

`proxy.js` uses only Node.js built-in modules. It:

- serves VoiceScribe at `http://localhost:3010`
- forwards the AI, translation and transcription calls with the keys from `.env` (this also avoids the CORS blocks of DeepL and OpenAI)
- listens on `127.0.0.1` only and refuses requests from web pages that are not local, so other websites cannot spend your API credit
- `ai-config.json` (optional, next to `proxy.js`) lists the models offered in the app; without it built-in defaults are used

---

## Browser compatibility

| Browser | Web Speech | Groq / Gemini | OpenAI Realtime | Document import |
|---|---|---|---|---|
| Chrome | ✅ | ✅ | ✅ | ✅ |
| Edge | ✅ best for German | ✅ | ✅ | ✅ |
| Firefox | ❌ | ✅ | ✅ | ✅ |
| Safari | ✅ | ✅ | ✅ | ✅ |

---

## Privacy

- API keys stay in `.env` on your PC; the page never holds them
- Your text and audio go only to the provider you choose
- Imported documents are read inside your browser; only the text you summarize or translate is sent
- No analytics, no tracking

---

## License

[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) — free to use and modify for personal/non-commercial purposes. Commercial use not permitted. Credit to Sparks72 required.

---

## ☕ Support

If this tool has been useful to you, you're welcome to buy me a coffee: **[paypal.me/PaulHarrison810](https://paypal.me/PaulHarrison810)**

More of my free browser tools: **[sparks72.github.io](https://sparks72.github.io/)**
