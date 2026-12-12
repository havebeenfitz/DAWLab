# DAWLab

> initial release by https://dawlab.online/
>
> The verison here has diverted too much from the initial one, use at your own risk

**Version control for music producers.** DAWLab saves versions of your DAW projects, shows their history, lets you try ideas on alternatives and go back to any version. It works on your Mac with no account. When you want to work with others, share a folder through your own DAWLab Hub.

Works with Ableton Live, Logic Pro, FL Studio, Pro Tools and Reaper projects.

![A project in DAWLab: versions on a rail, a parallel version and an alternative folded where they split, and the Unsaved changes row](docs/screenshots/history-rail.jpg)

---

## Install

1. Download `DAWLab-Mac-arm64-<version>-Installer.dmg`, open it and drag DAWLab to Applications.
2. The app is not signed by Apple yet, so macOS blocks the first launch. Right-click DAWLab in Applications, choose **Open**, then **Open** again. If macOS says the app "is damaged", run this once in Terminal:

   ```bash
   xattr -dr com.apple.quarantine /Applications/DAWLab.app && codesign --force --deep --sign - /Applications/DAWLab.app
   ```

## Projects and versions

![The Library with a shared folder and two projects](docs/screenshots/library.jpg)

- **Add a project**: click **+** in the Library and pick the project folder (or drag it in). DAWLab saves the first version.
- **Save a version**: when the project folder changes, an **Unsaved changes** row appears at the top of the history with the number of changed files. Describe what changed and click **Save**.
- **Discard**: the same row has **Discard**, which puts the folder back to the last saved version. Your current files go to the Trash first, in a folder named after the project, so you can still get them back.
- **Restore**: click a version on the rail, then **Restore** in the bar below. The folder becomes an exact copy of that version. Files the version doesn't have go to the Trash.
- **Nothing is lost when you switch**: before Restore, Make main or Discard changes the folder, DAWLab keeps any unsaved work as a version marked **Kept automatically**. **Bring back** on it returns everything as it was.
- **Alternatives**: try an idea without touching the main line. Use **Alternatives** (or Cmd+K) to create or switch. On the rail, each alternative is folded into one row where it split off; open it to see its versions.

### Logic projects in words

![A Logic project version: what changed in the song in words, the unsaved tempo change on the Unsaved changes row, and Logic's window files not counted as changes](docs/screenshots/logic-changes.jpg)

For Logic Pro projects DAWLab reads the project itself, so a version says what changed in the song, not just which files: markers added, moved or removed (with bars), tempo changes, channel strips added, renamed, louder or quieter, panned, muted or soloed, plugins added, removed or bypassed, regions moved, trimmed, added or removed, and how many MIDI notes and automation points changed. The same lines appear on the **Unsaved changes** row, in a version's details and in notifications about collaborators' versions.

- **Only real changes count**: moving Logic's windows or its project screenshot is not a change, and an audio file whose header Logic rewrote on open is compared by its sound, not its bytes. Versions still store every file exactly as it was.
- **Warning before a loss**: if a new version would no longer have markers, tracks, regions, plugins or MIDI notes that the version before it had, DAWLab lists them and asks before saving.
- **Not while it's open**: Restore, Make main and Discard wait until the project is closed in Logic, because Logic would save its open copy over the version you picked.
- For a Logic version DAWLab can't read with confidence, it says only that the project changed and never warns from a guess.

### Finding new projects

DAWLab can look through folders for projects you haven't added and offer them. **Settings > Watched Folders > Look for new projects in folders** turns that off: then only the projects you add yourself are in the Library.

## Sharing a folder

![The Share dialog: invites as collaborator or listener, open invite codes (blurred here), server space and people](docs/screenshots/share-folder.jpg)

1. Connect your hub once in **Settings > DAWLab server** (address and hub key).
2. Right-click a Library folder and choose **Share**. Every project in it is uploaded with its versions. The dialog shows where projects others add will go on your Mac: the folder your projects are already in. When they are in different folders, or there are none yet, pick one.
3. Create an invite as **Collaborator** (opens projects, saves versions) or **Listener** (plays previews). Send the code privately.
4. The folder owner always sees the open invite codes in the Share dialog. **Revoke** cancels a code; people who already joined stay. To remove someone, use the button next to their name. To share the work of running the folder, set someone's role to **Admin**: admins can invite, change roles, remove people, rename and delete projects, just like the owner. Only the owner can stop sharing.

### Joining with a code

![Joining a shared folder with an invite code (blurred here)](docs/screenshots/join.jpg)

Click **Join shared folder...** in the sidebar and paste the code. The server has to use https, unless it is the one you entered in Settings yourself or runs on your Mac. DAWLab shows what the folder contains, then downloads its projects with their full history, into a folder named after the shared folder inside the one you pick. A new code for a folder you are already in syncs that folder instead of joining twice.

### Where projects go on your Mac

Each shared folder has one folder on your Mac that its projects go in, each in a folder of its own. It is in the Share dialog under **On this Mac**, with **Change...**. Folder locations never leave your Mac: what is shared is relative to each project's folder.

- Projects you added stay where they are. Projects others add, and ones DAWLab downloaded, go in that folder.
- Changing it offers to move the projects DAWLab downloaded along, within the same drive. A project open in Logic waits until you close it.
- A folder shared before DAWLab 1.10.1 suggests the folder your projects are in once. **Keep as it is** stops that.
- DAWLab never downloads into a folder that already has files, or that another project uses: the copy gets a folder `test (2)` instead, and comes back there if it is deleted.
- On a drive that isn't connected, new projects wait for it. Renamed or moved in Finder, the folder is found again. Deleted, it is made again and the projects come back into it.
- It can't be your home folder, a whole disk, a folder inside a project, or another shared folder's folder (or one inside it). DAWLab warns about Desktop and Documents, which iCloud may move to the cloud.

### Renaming a project

Rename a project in DAWLab and everyone in the shared folder gets the new name. Only the owner and admins can. On every Mac the project's folder and its DAW file take the new name too: `snow/snow.logicx` becomes `hannah/hannah.logicx`. Nothing is downloaded again and nothing shows as changed, and older versions still compare and restore under the new file name.

- A project that is open in its DAW is renamed on that Mac at the first sync after you close it.
- A folder renamed in Finder is found again. When the owner or an admin renames a folder that carried the project's name, the project takes the new name for everyone. On other Macs the folder gets the project's name back.
- The folder you shared a project from, or pointed DAWLab at, keeps a name you gave it yourself. Copies DAWLab downloaded always carry the project's name.
- When a Mac already has another project with that name, its copy becomes `hannah (2)`. When another folder has the name, the copy keeps its folder. DAWLab says so either way.
- A project folder deleted from a Mac comes back at the next sync, under the project's name today.
- A project on a drive that isn't connected stays as it is, and follows once the drive is back.
- A rename made with a DAWLab older than 1.10 wasn't recorded. Each Mac works out the old name from what it knew itself (the project's name or folder there), or from the versions (one saved after the rename has the Logic file under the new name), and the Logic file follows too.
- A name has to work as a folder name: none of `/ \ : * ? " < > |`, and no dot at the start.

### Pull and Sync

![A shared folder syncing, with download progress](docs/screenshots/pull-progress.jpg)

DAWLab syncs shared folders every few minutes and after you save. **Pull** in a project (click **synced …** under its name), or **Sync now** on the folder, gets everyone's latest versions right away. Large files show their progress: size done, percentage and the file name.

If access to a folder is closed (you were removed, or the owner stopped sharing), the folder says so and keeps your copies. Enter a new code or stop syncing it.

### I'm working on it

Who works on a shared project shows as their avatar: next to the project's name and in the corner of its tile in the Library. **Open in Logic** sets yours by itself (with Undo). Without it, click the dashed **+** next to the name, or on a tile while hovering. When you save, **Keep working** is ticked and your avatar stays; untick it when you're done, and that save lets go once it's uploaded. Click your avatar to let go any time. While someone else works on a project, Open in and Save wait: click their avatar, or **Take over to save**, and it asks first. Setting or clearing it is one small request, and the others hear it over the connection DAWLab already keeps open, so nothing is polled.

## Parallel versions

When two people save on top of the same version, nothing is overwritten. The second save goes into a **parallel version**, an alternative named after its author, and DAWLab tells you where it went.

![Previewing someone else's parallel version in its own folder](docs/screenshots/preview.jpg)

- On the rail, a parallel version is folded into one outlined row where it split off, with Preview, Dismiss and a ⋯ menu (Listen, Compare, Make main). Open it to see its versions.
- **Preview** lays the whole project out in a folder of its own next to yours and opens it in your DAW. Your folder is not touched. **Back to mine** moves the preview folder to the Trash.
- **Compare** shows how their version differs from yours. For Logic projects it also lists what to bring over from theirs into yours (File > Import > Logic Projects in Logic), marks the things you both changed differently, and **Check my folder again** ticks off what your folder already has after you saved in Logic.
- **Make main** continues your line with their version. Your version stays in the history.
- **Dismiss** hides the notice for you, with a short reason that the author sees on the parallel version. The alternative stays for everyone. A newer version in it brings the notice back.

## Run your own hub

The hub is a small server that stores shared folders. It has no web pages: without the hub key or a member's token every request gets an empty 404.

**On Render:** create a Blueprint from this repository. `render.yaml` sets up the service with a disk at `/data` and generates `HUB_CREATE_KEY`. Keep the key in Render's environment settings or a secrets manager, never in the repository, and enter it once in DAWLab's settings. On the free instance the disk is wiped on restart, so use an S3-compatible bucket instead.

**Elsewhere:**

```bash
HUB_CREATE_KEY=<your-secret> docker compose up -d
```

| Variable | Meaning |
| --- | --- |
| `HUB_CREATE_KEY` | Required, 12+ characters. Lets DAWLab create shared folders on the hub. |
| `DATA_DIR` | Where data is stored (`/data` on Render and in Docker). |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_PREFIX`, `S3_FORCE_PATH_STYLE` | Store data in an S3-compatible bucket instead. Credentials come from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. |
| `PUBLIC_URL` | Public address, if a proxy changes the Host header. |
| `MAX_UPLOAD_MB` | Largest single file accepted (default 2048). |
| `CLIENT_IP_HEADER` | A header the proxy in front of the hub sets to the caller's address, so failed key and invite guesses are limited per caller (`cf-connecting-ip` on Render). Without it the connection's address counts; never set it to a header callers can send themselves. |

---

## Build from source

Requires Node.js 26, the current LTS (pinned for [mise](https://mise.jdx.dev) in mise.toml), and npm.

```bash
npm install
npm run dev        # the app with hot reload
npm run build      # installers in release/<version>/
```

On macOS, build an unsigned DMG with:

```bash
npm run build:renderer && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --arm64
```

## Development

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the Electron app in development with hot reload |
| `npm run build` | Type-check, bundle, and package desktop installers |
| `npm run build:renderer` | Bundle renderer + main without packaging |
| `npm run lint` | ESLint (`--max-warnings 0`) |
| `npm run test:unit` | Run the test suite once (CI mode) |
| `npm run test` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with a coverage report |

### Tech stack

- **[Electron](https://www.electronjs.org/) 40**: desktop shell
- **[React](https://react.dev/) 18** + **[TypeScript](https://www.typescriptlang.org/)**: UI
- **[Vite](https://vite.dev/) 7**: build tooling (via `vite-plugin-electron`)
- **[Tailwind CSS](https://tailwindcss.com/)**: styling
- **[Vitest](https://vitest.dev/)**: testing

### Project structure

```
electron/            Electron main process (Node.js)
  main.ts            IPC handlers and app lifecycle
  preload.ts         Secure contextBridge to the renderer
  dawvcs/            The DAWLab version-control engine
    core/            Content-addressable storage, registry, logs, DAW detection
    operations/      init, commit, rollback, branch, clean, scan, ...
  workers/           Worker threads (metadata extraction, plugin scanning)
src/                 React renderer (no Node.js access)
  pages/             Library, History, Settings
  components/        UI components
  hooks/             Data + action hooks that call into IPC
  types/             Shared TypeScript types
```

The renderer never touches the filesystem directly: all disk and VCS work happens in the main process and is reached through typed IPC calls.

---

## Contributing

Contributions are welcome. Please run `npm run lint` and `npm run test:unit` before opening a pull request, and keep changes focused.

## License

Licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)**.

You are free to **use, modify, and share** DAWLab for any **noncommercial** purpose: personal projects, learning, research, education, and nonprofit or government use. **Commercial use is not permitted**: you may not sell DAWLab, offer it as a paid product or service, or otherwise use it to make money. See the [LICENSE](LICENSE) file for the full terms.

> Note: this is a *source-available*, noncommercial license, not an OSI-approved open-source license (open-source licenses must permit commercial use).

Copyright © 2026 Oleg Mrynskyi.
