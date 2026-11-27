# Orbit v1.0

Orbit is a Windows desktop app for node-based projects, local Codex runs, and project chat.

## Launch

Download `Orbit-Windows-x64.zip` from [Releases](https://github.com/GeorgyRomanov/Orbit/releases/latest). Extract the entire archive, open the `Orbit-win32-x64` folder, and launch `Orbit.exe`. The executable is unsigned, so Windows may show a SmartScreen warning.

On first launch, Orbit checks for Codex. Click **Connect Codex** to use an existing sign-in, or **Sign in to Codex** to authenticate in your browser. If Codex is missing, install the [native Windows Codex CLI](https://developers.openai.com/codex/cli) and choose **Check again**. **Locate Codex…** supports custom installations. Select **Codex** under **Agents** to return to setup later. Codex retains its own local sign-in.

To launch from source, run `npm install` and then `npm start`. To package the Windows build, run `npm run pack:win`.

Orbit saves projects, nodes, links, messages, and folder paths in `workspace.json` in the local Electron app data directory. A new profile starts with an empty canvas.

Use **New project** to choose a location and create a named project folder there. Its main canvas defaults to **Main**. Subspaces and regular subfolders live under the project folder. Nested Subspaces and regular folders follow their parents on disk. Earlier projects use their existing layout. Use **Open canvas folder** to open the active canvas folder. Each canvas exports `workflow.json` alongside its text and local assets. Deleting a node keeps its archived files.

## Projects and canvas

- Click a project folder to reveal its main canvas and Subspaces. **New folder** lets you choose the project folder, a nested folder, or a group in the Projects sidebar.
- Drag the inner edge of Projects or Chat to resize the panel. Orbit remembers both widths.
- Right-click an empty part of the canvas to create a node. Ctrl+V accepts text, images, and files from the clipboard, including multiple files copied in File Explorer. Paste with a List selected to insert the whole batch into that List.
- Choose **Comment** to leave a short label at a point on the canvas. Click the green label to edit it or drag it to move the comment. Drag the pointer to snap it to one of eight outward-facing positions around the label. Choose **Note** for a blue paper-style card with editable multiline text. Start typing to replace the sample text, or drag left near it to select and delete it first. Drag empty space to move the note, or use **Delete note** from its context menu.
- Click a node's title or press **F2** to rename it. Drag from the title to move the node. A connected node's name accompanies its data when passed to Codex.
- Right-click a folder, Space, or Subspace and choose **Remove**. The dialog lets you keep local files or move the Orbit-created folders to the Windows Recycle Bin.
- Move the canvas with the right mouse button or scroll wheels. Ctrl+wheel zooms around the pointer. **Canvas dots** adjusts size, density, color, and brightness, with separate size, color, and brightness for dots near the cursor. Orbit saves these settings across restarts.
- Drag a node by its heading or card. Drag across text to select it. Hover an edge or corner of a card to reveal its resize handle. Image nodes keep their original proportions.
- Copy a selected node with Ctrl+C and paste it at the pointer with Ctrl+V. Alt+drag duplicates a node. Pressing Alt after a drag starts temporarily disables snapping.
- Drag across empty canvas with the left button or Shift-click cards to select a group. You can move or delete the selection, or copy it with the links between selected nodes.
- Press Ctrl+Z in the canvas to undo node edits for the current project or subspace. Removing a node and its connections is one undo step.
- Agent labels follow the order of their dependencies. Parallel and disconnected agents are ordered by when they were added.
- Nearby node edges and connection anchors snap into alignment, with stronger attraction during slow drags. Select a node to highlight its connections. Hover a node to reveal its output arrow, then drag from the arrow to an agent heading. Drop a connection on empty canvas to add and connect an agent. Right-click a node for its settings.
- File nodes can save a copy. Project nodes open the local folder. Hover a standalone Text, Image, Video, Audio, File, or project artifact node to find **Show in folder** to the left of its title. It selects the saved file or folder in File Explorer.
- Image and Video nodes show the original media dimensions at the right edge of the header, above the preview.
- Select a List and paste text to add a card at the top. Text previews show up to two lines and reveal the full text on click. Text and audio lists stack vertically, with the newest additions first. Audio has a seekable waveform for supported files up to 32 MB. Video controls sit below the preview. Hover or focus the speaker to adjust volume. Click it to mute or unmute.
- Open a Subspace from its card or from the project tree. Its heading also has a folder button that opens the Subspace directory in File Explorer. Connect the nested workflow through **Input** and **Output**, then press **Run** on the parent Subspace node. Steps feeding Output run in order, and Output returns one artifact to the parent canvas.

## Codex and chat

Orbit uses the installed Codex CLI and its existing sign-in. Connect text, images, or files to the agent's shared input and press **Run**. The result node appears immediately with elapsed time, a status, and a **Stop** button. On repeat runs, progress appears directly beneath the result heading, above existing cards. The running agent has an animated outline, and a pulse travels along its connections. Chat shows progress and agent messages as they arrive. When the run finishes, its result appears in the same node. Connect that node to another agent to reuse the result, then run that agent manually.

Use the **Agent** menu on a node to switch agents. Each Codex node has its own **Model**, **Reasoning**, and **Permissions**. The model menu shows options from the local Codex catalog. **Approve for me** uses Codex automatic review and is on by default. **Ask for permission** opens approval requests in Orbit. Choose **Custom** and **Edit permissions** to set the sandbox, when to ask, and who reviews requests.

Connect two or more whole Lists to an agent to run all combinations, taking one item from each List per request. Four prompts and four image references produce 16 requests and one output List. The prompt determines whether a request produces text, an image, or another artifact. A single connected List is passed as a group. Individual card connections and other inputs accompany every request.

Use **−** and **+** or type a number into **Iterations** to run an agent more than once with the same inputs. With multiple Lists, each combination runs for the selected number of iterations. Runs execute in sequence and add their results to a single output List. **Stop** interrupts the current run and keeps completed results.

Multiple outputs from one run and repeated results from the same agent form one List node. Images and videos use up to three cards per row. Drop an image, video, audio, or text node onto another node of the same kind to group them. A standalone image or video dragged over an existing List previews at the insertion point and slides into its final position on drop. Drag a text, image, or video card onto empty canvas to make it a standalone node. Hover a card for its output arrow on the right and its remove and folder buttons on the left. The folder button selects that item's file in File Explorer. Select the heading icon or drag from its arrow to act on the whole List. Click empty canvas to clear the selection.

Codex runs in the active canvas folder or the configured working folder for an earlier project, with the `workspace-write` sandbox by default. Orbit keeps copies of returned artifacts in the canvas folder. If Codex cannot run commands, Orbit can build a new project from a structured response containing text files. Image generation depends on its availability in Codex. Set `ORBIT_CODEX_PATH` if the CLI executable is installed in a custom location.

Use **All Agents** in the chat header to see all conversations and runs on the active canvas, or select an agent to see its own history. Messages sent with a specific agent selected start a chat request for that agent with its recent conversation as context. Messages sent from **All Agents** go to Codex. Current tool activity appears as a temporary status, and agent commentary stays in the conversation. Chat supports attachments and keeps your draft when collapsed. Dictation uses the Web Speech API when available and may require internet access. The voice screen, general settings, and Add machine provide entry points for future integrations.

## Backend adapter

`src/api.js` exposes the adapter used by the renderer:

```js
window.WorkflowApp.setBackendAdapter({
  async sendMessage({ projectId, message, files }, report) {
    return { text: 'Agent reply', agentName: 'Codex', progress: ['Prepared the context'] };
  },
  async runNode({ projectId, nodeId, agentId, provider, folder, instruction, inputs }, report) {
    report?.({ kind: 'status', text: 'Processing the request…' });
    return { artifact: { kind: 'text', text: 'Node result' }, progress: ['Complete'] };
  },
  async startVoiceSession({ projectId, agentId }) {
    return { sessionId: '...' };
  }
});
```

The Electron bridge handles persistence, Windows dialogs, and local file and folder actions. `text` artifacts have a `text` field, `image` artifacts have an `image` preview and optional original `path`, and `list` artifacts have ordered strings or typed artifacts in `items`. The `file`, `project`, `audio`, and `video` kinds use an absolute `path` and an optional `name`. Agent inputs contain `{ port, node, artifact }`, with `port` set to `data`. An item connection also supplies its index in `item`. Older responses with `content` or `image` fields are supported.

Libghostty is a candidate for a future agent terminal layer.

Orbit uses a consistent set of outline icons in the workspace and retains the Codex logo from the Orbit Figma design. Additional Iconsax assets are covered by `assets/icons/LICENSE-iconsax-react.txt`. Inter is bundled under the SIL Open Font License in `assets/fonts/LICENSE`.
