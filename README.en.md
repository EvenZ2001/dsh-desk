<p align="center"><a href="README.md">简体中文</a>　·　<b>English</b></p>

![DSH Desk illustrated selection and launcher workflow](docs/en.png)

# DSH Desk for Windows

[Download the prebuilt plugin](https://github.com/EvenZ2001/dsh-desk/releases/latest/download/dsh-desk.tgz) · [Releases](https://github.com/EvenZ2001/dsh-desk/releases) · [Report an issue](https://github.com/EvenZ2001/dsh-desk/issues)

Select a sentence in a document, translate it, then ask how the wording changes in context. Keep the card beside your text or continue in DeepSeek Harness with the original passage and replies.

## Get started

Use DSH Desktop on Windows with a configured model. The declared DSH range is `^0.3.0-rc.3`. Disable overlapping shortcuts in `dsh-float` or `dsh-floating-assistant` first. Paste the URL below into **Plugins → Add plugin**, or run this with the DSH CLI.

```powershell
dsh plugin add https://github.com/EvenZ2001/dsh-desk/releases/download/v1.0.1/dsh-desk.tgz
```

Enable the plugin and press **Alt + Space**. The helper downloads Electron on first use if no suitable local runtime is found. Only file search requires [Everything 1.5](https://www.voidtools.com/forum/viewforum.php?f=12).

| Shortcut | Action |
| --- | --- |
| `Alt + Space` | Toggle chat. Pick a project or stay ungrouped, choose an agent preset and model. |
| `Ctrl + Alt + Shift + S` | Capture a region for a vision model. |
| `Alt + Q` | Ask about selected text after enabling manual activation. |
| `Ctrl + K` | Search local files in the launcher. `Esc` returns to chat. |
| `Enter` / `Ctrl + Enter` / `Ctrl + Shift + C` | Open, reveal or copy the selected path. |

## Make it yours

Explain, summarize, translate or create a custom action. Drag, pin or fold the same answer card inside and outside DSH. Prefer fewer interruptions? Switch from automatic selection to a shortcut or hold Ctrl or the right mouse button for 550 ms. The latter may also open the native menu. Use `···` to pause for 15 minutes or exclude an app.

Choose Claude, Codex or DSH styling with light, dark or system appearance. Check active shortcuts in settings if a key conflicts. For missing files, test the instance and check drive indexing in Everything.

## Privacy and development

The Windows helper listens for configured gestures and shortcuts. It can read selections, surrounding text and OCR regions. Exclude sensitive apps. AI actions share relevant content with the configured DSH model and tools. File queries use local Everything IPC.

Chat and selection history have separate switches. Continuing in DSH saves the conversation even with history off. Attachments, logs, memory and providers have separate retention policies.

On Windows with Node.js 24, run `npm ci`, `npm run build`, `npm test`, then `npm pack`. Some integration tests require native modules, Electron or a running Everything instance. Include DSH version, display scaling and reproduction steps in issues. Redact private content.

[MIT](LICENSE). Built on `dsh-float` and `dsh-floating-assistant`. See [launcher](LICENSE-float) and [selection](LICENSE-selection) notices and the bundled third-party licenses.
