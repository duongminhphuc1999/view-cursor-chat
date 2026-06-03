# Transcript Viewer

Lightweight Express app for browsing Cursor transcript sessions and watching `.jsonl` logs update in real time.

## What it does

- Lists transcript sessions grouped from a transcript root directory.
- Opens a session view with file list, event timeline, and metadata.
- Streams live updates through Server-Sent Events while transcript files change.
- Serves attached transcript assets such as images.

## Requirements

- Node.js 18 or newer
- npm

## Setup

```bash
npm install
```

## Run

```bash
npm start
```

Open:

- `http://localhost:8081/transcripts`
- `http://localhost:8081/` redirects to `/transcripts`

## Configuration

### `PORT`

Optional. Changes the listening port.

```bash
PORT=3000 node server.js
```

Or:

```bash
PORT=3000 npm start
```

PowerShell:

```powershell
$env:PORT=3000; npm start
```

### `TRANSCRIPT_DIR`

Optional. Points the server to the transcript root directory.

The server looks for transcript data in this order:

1. `TRANSCRIPT_DIR`, if it exists
2. `./agent-transcripts` next to `server.js`
3. Any `agent-transcripts` folder found under Cursor project storage

Example:

```bash
TRANSCRIPT_DIR=/path/to/agent-transcripts node server.js
```

PowerShell:

```powershell
$env:TRANSCRIPT_DIR="C:\path\to\agent-transcripts"; npm start
```

## Routes

- `GET /transcripts` - main session browser UI
- `GET /transcripts.json` - session index in JSON
- `GET /transcripts/session.json?session=...` - session detail payload
- `GET /transcripts/file?path=...` - serve a transcript asset file
- `GET /transcripts/stream?path=...` - live SSE stream for one transcript file

## Project files

- `server.js` - Express server and transcript APIs
- `transcripts.html` - main browser UI
- `transcript-viewer.html` - alternate transcript viewer UI

## Notes

- The server is designed to work on Windows, macOS, and Linux.
- If your transcript files contain relative image paths, the UI will render them as previews when possible.
- After cloning the repo, run `npm install` before `npm start`.

