# Apsis

Apsis is a Windows Electron app for visual workflows backed by locally installed Codex and OpenCode CLIs. `src/app.js` renders the canvas and chat. `src/store.js` initializes and migrates project state. `src/api.js` connects renderer requests to the Electron preload bridge. `electron/main.cjs` handles IPC and local state. `electron/codex.cjs` runs Codex and validates shared request artifacts. `electron/opencode.cjs` discovers OpenCode and reads its model and agent settings.

## Development

- Run `npm ci` to install developer dependencies, `npm run check` for syntax checks, and `npm start` to launch the desktop app.
- Run `npm run pack:win` to build the Windows x64 distribution. Test the packaged executable from a completely extracted ZIP with an isolated app profile before releasing it.
- Use isolated fixture projects and a mock Codex transport for tests that exercise chat, agent runs, permissions, or first-launch setup.

## Codex integration

- Apsis detects a native `codex.exe`, checks its login status, and lets the local user connect or sign in. Codex owns its own authentication. Apsis stores its selected executable path locally.
- The runtime prompt is built in `electron/codex.cjs` and describes the instruction, named inputs, output directory, and expected structured result. Images are attached separately. Projects and users may supply their own workspace instructions.
- Keep local Codex credentials, Apsis workspace state, generated media, personal names and paths, and test profiles out of commits and release archives. The ZIP contains the application and its runtime files.
