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
| PATCH | `/api/space/members/:memberId` | owner/admin | `{ role: "admin" \| "edit" \| "listen" }` | `{ member }`. The owner's role can't be changed. |
| DELETE | `/api/space/members/:memberId` | owner/admin, or the member themself (leaving) | – | `204`. The owner can't remove themself; they use `DELETE /api/space`. |
| GET | `/api/space/invites` | owner/admin | – | `[{ id, role, expiresAt, maxUses, uses }]`. Codes are never returned again. |
| POST | `/api/space/invites` | owner/admin | `{ role, expiresInDays?, maxUses? }` | `201 { id, code, role, expiresAt, maxUses }` |
| DELETE | `/api/space/invites/:inviteId` | owner/admin | – | `204` |
| POST | `/api/join` | invite code in body | `{ code, memberName }` | `200 { space, me, token }`. A bad, expired or used-up code gets the hidden 404. Rate limited per IP: 10 failures per 15 minutes, then everything is the hidden 404 until the window passes. Malformed JSON is also the hidden 404. A valid code with a bad `memberName` is `400 { error }` and doesn't use the code up. |
| POST | `/api/invite/peek` | invite code in body | `{ code }` | `200 { space: { id, name }, role, invitedBy, projectCount, memberCount, expiresAt }` (`InvitePreview`). Doesn't use the code up. Anything else is the hidden 404; failed peeks count toward the same per-IP limit as `/api/join`. |
| POST | `/api/space/projects` | owner/admin/edit | `{ log }` (same as the old create) | `201 { project: { id, name, daw, addedAt, addedBy } }` |
| DELETE | `/api/space/projects/:projectId` | owner/admin | – | `204`. Removes the project from the space. |
| * | `/api/space/projects/:projectId/...` | member | – | Same sub-routes and semantics as `/api/project/...`: `GET ''`, `PUT log`, `POST objects/missing`, `PUT\|GET\|HEAD objects/:hash`, `PUT\|GET commits/:cid/filemap`. `GET\|POST commits/:cid/comments` is a stub that answers `[]` and stores nothing, for apps older than 1.8. Write and filemap routes need owner/admin/edit. `GET ''` returns `{ role, log }`, with `role` mapped `owner` and `admin` → `edit`. |

Validation: `name` (space) is trimmed, 1–100 characters; `memberName` is trimmed, 1–60 characters. Invite `expiresInDays` and `maxUses` must be whole numbers in range or are `400`. `GET /api/space/invites` lists every invite the owner hasn't revoked, expired and used-up ones included (compare `expiresAt` and `uses`/`maxUses`).

Response shapes:

- `space` = `{ id, name, createdAt }`
- `me` = `{ id, name, role }`
- `members` = `[{ id, name, role, joinedAt }]`
- `projects` = `[{ id, name, daw, addedAt, addedBy, updatedAt }]`, where `updatedAt` is when that project's log was last written.

A project id that isn't in the caller's space is the hidden 404, exactly like a bad token.

## Change events

Apps don't poll. Each app keeps one `GET /api/space/events` stream open per shared folder, with its member token in `X-Hub-Token` (a bad token is the hidden 404, like everywhere else). The hub writes:

- `event: hello` once, when the stream opens.
- `event: change` with `data: { kind, projectId?, by }` when another member changed the folder. `kind` is `versions` (a `PUT log`), `projects` (a project added, renamed or deleted) or `space` (folder renamed, someone joined, a role changed, someone left or was removed). The member who made the change (`by`) doesn't get it.
- `event: closed`, then the end of the stream, when that member was removed or left, or the folder was deleted.
- A comment line `:` every 50 seconds as a heartbeat, so proxies keep the connection open and the app can tell a dead stream from a quiet one.

Events carry no content: the app fetches what changed with the usual routes. It reconnects with growing, jittered waits (2 s up to 5 min), treats 2 minutes without a byte as a dead stream, and after a reconnect looks once for anything it missed. At most 3 streams per member token stay open; a new one closes the oldest.

A `PUT log` is announced only when the set of versions changes (commit ids per branch, previews, dismissals). Every sync writes its logs, and two Macs differ in details like `metadata` or `bpm`; announcing those made apps wake each other forever. See [the incident](incidents/2026-11-27-sync-loop.md).


Shared helpers in `shared/hub-protocol.ts`: `normalizeInviteCode`, `isInviteCode`, `formatInviteCode`, `buildJoinLink(hubUrl, code)` and `parseJoinLink(link)`, which returns `{ hubUrl, code }` with `code` already formatted as `DAWL-XXXX-XXXX-XXXX`.
