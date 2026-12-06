# Departments

Right-click a chat inside its project in the sidebar and choose **Department role**.
You can also assign roles in **Settings → Departments** with the project expanded.
All chats start as **None**. The first Primary or Worker assignment enables that
project's compact view. Removing its last assignment restores its ordinary list.

Primary chats keep their full rows. Worker tiles start below the primary chat
titles at the same indent. Hover or keyboard-focus a tile to reveal its name
inside the tile. Tiles show working and error indicators
when Codex supplies the chat's current sidebar status. They omit unread and
input-request badges. Assigning a role changes presentation only.

Hover or focus the project header and use **Show all chats** to reveal the native
list, including unassigned chats. **Show departments** switches back. A saved
department outside the visible page remains reachable by its last known title
and native destination. Recents, Pinned and Activity keep their ordinary layout.

The optional settings pattern hides matching title text in department labels.
For example, `^[AS]\s*-\s*` displays `A - Director` as `Director`. Leave it blank
to display the original titles. Roles and the pattern are stored in CodexDC's
`storage/local.departments.json` outside the renderer profile.
