# DAWLab Hub: shared folders (spaces)

A **space** is a shared folder: a named set of projects plus the people who can
reach it. It replaces per-project edit/listen links as the way to share. The
older `/api/project` routes keep working for projects shared before spaces.

Everything is only reachable from the DAWLab app. The hub has no web pages:
without a valid key, token or invite code every request still gets the same
empty `404` (`Content-Length: 0`, `Connection: close`).

## Roles

| Role     | Projects: files, versions | Previews | Manage people and invites |
|----------|---------------------------|----------|---------------------------|
| `owner`  | read + write              | yes      | yes                       |
| `admin`  | read + write              | yes      | yes                       |
| `edit`   | read + write              | yes      | no                        |
| `listen` | no                        | yes      | no                        |

A space has exactly one owner, the member who created it. The owner or an admin can make any other member an admin (`PATCH /api/space/members/:id` with `role: "admin"`) and take it back. Admins can do everything the owner can (rename the folder and its projects, delete projects, invite, change roles, remove people, see server space) except deleting the space (`DELETE /api/space`, "Stop sharing"), and nobody can change or remove the owner. Invites give `edit` or `listen` only.

## Tokens and storage

- Every member has their own token, sent as `X-Hub-Token` (or `Authorization: Bearer`).
- `tokens/<sha256(token)>.json` holds `{ "kind": "member", "spaceId", "memberId" }`. Legacy project tokens hold `{ projectId, role }` and keep working on the `/api/project` routes only.
- The member's role is read from `spaces/<spaceId>/members.json` on every request, so role changes and removals take effect at once. A removed member's token record is deleted.
- Space layout:

  ```
  spaces/<id>/meta.json      { id, name, createdAt, deleted? }
  spaces/<id>/members.json   [{ id, name, role, joinedAt, tokenHash }]
  spaces/<id>/invites.json   [{ id, codeHash, role, createdAt, expiresAt, maxUses, uses, createdBy }]
  spaces/<id>/projects.json  [{ id, name, daw, addedAt, addedBy }]
  invites/<codeHash>.json    { spaceId, inviteId }   (lookup index so a join finds its space)
  ```

- Project data stays at `projects/<projectId>/...`. Each project's `meta.json` gains `spaceId` and `updatedAt` (set on every log write; `projects[].updatedAt` comes from it).

## Invite codes

- Format: `DAWL-XXXX-XXXX-XXXX`. That is 12 Crockford base32 characters (`0-9 A-Z`, without `I L O U`), 60 random bits.
- Normalize before hashing: uppercase, strip everything except `[0-9A-Z]`, drop the `DAWL` prefix, map `I L` → `1` and `O` → `0`.
- Only `sha256(normalized)` is stored. Codes expire after 1–30 days (default 7) and allow 1–100 uses (default 10).
- An app link carries the hub address too: `dawlab://join?hub=<urlencoded hub origin>&code=<code>`.

## API

All bodies are JSON. Errors that a caller without access could use to probe the hub are the hidden empty `404`. Errors shown to a valid member are `{ "error": "<text a musician can read>" }`.

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/api/spaces` | `X-Hub-Key` | `{ name, memberName }` | `201 { space, me, token }`. The key is checked first (bad key: hidden 404); then a blank `name` or `memberName` is `400 { error }` with nothing created, so the app can use it as a "test connection". |
| GET | `/api/space` | member | – | `{ space, me, members, projects }` |
| GET | `/api/space/events` | member | – | `200 text/event-stream`, see [Change events](#change-events). |
| PATCH | `/api/space` | owner/admin | `{ name }` | `{ space }` |
| DELETE | `/api/space` | owner | – | `204`. Deletes every member token and marks the space deleted. |
| PATCH | `/api/space/members/:memberId` | owner/admin | `{ role: "admin" \| "edit" \| "listen" }` | `{ member }`. The owner's role can't be changed. A role of `edit` or `listen` also revokes the invites that member created. |
| DELETE | `/api/space/members/:memberId` | owner/admin, or the member themself (leaving) | – | `204`. The owner can't remove themself; they use `DELETE /api/space`. The invites that member created are revoked, so nobody gets back in with one. |
| GET | `/api/space/invites` | owner/admin | – | `[{ id, role, expiresAt, maxUses, uses }]`. Codes are never returned again. |
| POST | `/api/space/invites` | owner/admin | `{ role, expiresInDays?, maxUses? }` | `201 { id, code, role, expiresAt, maxUses }` |
| DELETE | `/api/space/invites/:inviteId` | owner/admin | – | `204` |
| POST | `/api/join` | invite code in body | `{ code, memberName }` | `200 { space, me, token }`. A bad, expired or used-up code gets the hidden 404. Rate limited per IP: 10 failures per 15 minutes, then everything is the hidden 404 until the window passes. Malformed JSON is also the hidden 404. A valid code with a bad `memberName` is `400 { error }` and doesn't use the code up. |
| POST | `/api/invite/peek` | invite code in body | `{ code }` | `200 { space: { id, name }, role, invitedBy, projectCount, memberCount, expiresAt }` (`InvitePreview`). Doesn't use the code up. Anything else is the hidden 404; failed peeks count toward the same per-IP limit as `/api/join`. |
| POST | `/api/space/projects` | owner/admin/edit | `{ log }` (same as the old create) | `201 { project: { id, name, daw, addedAt, addedBy } }` |
| PATCH | `/api/space/projects/:projectId` | owner/admin | `{ name }` | `{ project, rename }`. `rename` is `{ from, to, at }`, or `null` when the name stays the same. The hub also adds it to the project log's `renames`, see [Renames](#renames). A name that can't be a file name is `400 { error }`. |
| DELETE | `/api/space/projects/:projectId` | owner/admin | – | `204`. Removes the project from the space. |
| PUT | `/api/space/projects/:projectId/working` | owner/admin/edit | – | `{ working }`. "I'm working on it": the caller's flag on the project, taking it over from anyone else. Setting it again changes nothing. |
| DELETE | `/api/space/projects/:projectId/working` | owner/admin/edit | – | `{ working }`. Clears the caller's own flag; someone else's stays. |
| * | `/api/space/projects/:projectId/...` | member | – | Same sub-routes and semantics as `/api/project/...`: `GET ''`, `PUT log`, `POST objects/missing`, `PUT\|GET\|HEAD objects/:hash`, `PUT\|GET commits/:cid/filemap`. `GET\|POST commits/:cid/comments` is a stub that answers `[]` and stores nothing, for apps older than 1.8. Write and filemap routes need owner/admin/edit. `GET ''` returns `{ role, log }`, with `role` mapped `owner` and `admin` → `edit`. |

Validation: `name` (space) is trimmed, 1–100 characters; `memberName` is trimmed, 1–60 characters. A project's new `name` is trimmed and must work as a file name: 1–120 characters, none of `/ \ : * ? " < > |` or control characters, no leading dot. Invite `expiresInDays` and `maxUses` must be whole numbers in range or are `400`. `GET /api/space/invites` lists every invite the owner hasn't revoked, expired and used-up ones included (compare `expiresAt` and `uses`/`maxUses`).

Response shapes:

- `space` = `{ id, name, createdAt }`
- `me` = `{ id, name, role }`
- `members` = `[{ id, name, role, joinedAt }]`
- `projects` = `[{ id, name, daw, addedAt, addedBy, updatedAt }]`, where `updatedAt` is when that project's log was last written.
- `working` (in `GET /api/space` and the working routes) = `{ rev, claims: { [projectId]: { by, name, since } } }`: who works on which project, one person per project. `rev` goes up with every change, so an app keeps the newest of what it hears. Claims of people who left and of deleted projects are left out. Hubs older than 1.12 don't send it, and apps then show no flags.

A project id that isn't in the caller's space is the hidden 404, exactly like a bad token.

## Renames

A project log carries `renames`: `[{ from, to, at }]`, oldest first, one entry per rename of the project. For a shared project only the hub adds entries, on `PATCH /api/space/projects/:projectId`, so only the owner or an admin can: `renames` in a `PUT log` body are ignored, and the hub's list is kept whatever a log from an older app or another Mac says. Each entry's `at` is later than the one before, whatever the clocks say. An app renaming a project that isn't shared adds its own entries. A pull in the app joins the hub's list with the local one.

Entries come from the hub or another Mac, so apps trust nothing in them: an entry whose `from` or `to` isn't a valid project name (see Validation above; it could point outside the project folder), or whose `at` isn't an ISO time, is dropped. Names are compared in Unicode NFC.

Apps use the list for the DAW file. Renaming a project renames its folder and the DAW file named after it (`snow/snow.logicx` to `hannah/hannah.logicx`) on every Mac, but versions are never rewritten: a version saved before the rename still lists `snow.logicx`. Wherever a version meets the project folder (unsaved changes, comparing, restoring) the app reads the version's top-level DAW file under today's name, by following `renames`. A Mac that hasn't followed a rename yet, because the project is open in its DAW, keeps the old file name and applies only the renames it has followed. Uploads and downloads use the stored names.

On each Mac the folder follows like this: a copy the app laid out always carries the project's name; a folder of the user's own (they shared the project from it, or pointed the app at it; the app remembers which, also after they are removed and invited again) follows only while it carries the project's name. A folder is never renamed over another folder, and never when it is a disk, the home folder or one of the folders macOS keeps in it (Music, Documents...), holds another project or is inside one.

A rename made by an app from before renames were recorded has no entry. An app that follows a rename without one remembers the names it knew the project by (its name on that Mac, its folder's name when the app laid the folder out) in its local log, never sent. A folder found renamed by hand in that sync doesn't count: its name is the user's. After the next pull, when the hub's list doesn't already take the DAW file to the new name, and the DAW file at the top of the folder still carries one of those names, the app adds that rename to its own list only. A Mac that already took the new name and folder knows no old name; there the versions tell it: one version with `snow.logicx` at the top, the next with the same files but `hannah.logicx` (the project's name today), while the folder still has `snow.logicx` and no `hannah.logicx`.

A rename never happens under other work on the project: it waits for a running sync of the shared folder, and for a save or a restore in flight. A project on a drive that isn't connected keeps its name and folder until the drive is back. A folder deleted from a Mac is laid out again under the project's current name, and a rename cut short (the app was closed in the middle) is finished at the next start or sync.

## Folders on each Mac

Nothing about where a Mac keeps projects reaches the hub: logs carry no paths, and file lists are relative to the project folder (the hub refuses an absolute path or `..`). Each Mac keeps one folder per shared folder (its root) for the projects that arrive there:

- Sharing: the folder the sharer's projects are in; the app asks when they are in different folders, in none, or in one that can't be a root. Joining: a folder named after the shared folder inside the one the member picks. A folder shared before roots were settled suggests the folder the sharer's projects are in, once.
- A root is never a disk, the home folder, `~/Library`, `~/Applications`, the app's own data, a folder inside a project, or another shared folder's root, inside it or holding it. Joining checks this before the invite is used. Desktop and Documents get a warning about iCloud.
- Downloads never go into a folder that already has files, is a file, or is another project's: the copy's folder gets a number. A deleted copy comes back into the root, under its number when it had one; a folder of the member's own comes back where it was.
- On a drive that isn't connected, new projects wait. Renamed or moved next to where it was, the root is found again by its identity, with the projects in it. Deleted, it is made again. Gone with the folder it was in, new projects wait until another root is picked.
- Changing the root can move the copies the app laid out, each only as a move within one disk, never over another folder, and not while the project is open in its DAW.

## Change events

Apps don't poll. Each app keeps one `GET /api/space/events` stream open per shared folder, with its member token in `X-Hub-Token` (a bad token is the hidden 404, like everywhere else). The hub writes:

- `event: hello` once, when the stream opens.
- `event: change` with `data: { kind, projectId?, by }` when another member changed the folder. `kind` is `versions` (a `PUT log`), `projects` (a project added, renamed or deleted), `space` (folder renamed, someone joined, a role changed, someone left or was removed) or `working` (someone set or cleared their working flag). A `working` event also carries `working` (the project's claim now, or `null`) and `rev`, so apps apply it without fetching anything; apps older than 1.12 ignore it. The member who made the change (`by`) doesn't get it.
- `event: closed`, then the end of the stream, when that member was removed or left, or the folder was deleted.
- A comment line `:` every 50 seconds as a heartbeat, so proxies keep the connection open and the app can tell a dead stream from a quiet one.

Apart from `working`, events carry no content: the app fetches what changed with the usual routes. It reconnects with growing, jittered waits (2 s up to 5 min), treats 2 minutes without a byte as a dead stream, and after a reconnect looks once for anything it missed. At most 3 streams per member token stay open; a new one closes the oldest.

A `PUT log` is announced only when the set of versions changes (commit ids per branch, previews, dismissals). Every sync writes its logs, and two Macs differ in details like `metadata` or `bpm`; announcing those made apps wake each other forever. See [the incident](incidents/2026-11-27-sync-loop.md).


Shared helpers in `shared/hub-protocol.ts`: `normalizeInviteCode`, `isInviteCode`, `formatInviteCode`, `buildJoinLink(hubUrl, code)` and `parseJoinLink(link)`, which returns `{ hubUrl, code }` with `code` already formatted as `DAWL-XXXX-XXXX-XXXX`.
