# Project Manager

Colors projects in the sidebar, adds icons to chats and hides the projects you
do not need. It replaces Project Colors.

## Hiding projects

Choose **Hide project** in a project's context or overflow menu to remove the
project and its chats from the sidebar. While projects are hidden, a button to
the left of **Activity view** and **Search** shows them again, dimmed. Choose
**Unhide project** in the menu of a dimmed project, or use the list in the
tweak's settings, to keep it visible. The button applies to its own window and
starts switched off.

Activity view leaves out the chats of hidden projects as well, including chats
that need attention. The same button shows them there, dimmed.

The tweak's settings can also hide projects and their chats when they have not
been used for a number of days. This is off by default and starts at 14 days.
A project's last use is the newest activity in any of its chats, its creation,
or the last time you unhid it, whichever is latest.
A new chat brings an automatically hidden project back.

Opening a chat or ChatGPT project from search, from a link in another chat, or
with a shortcut unhides its project. Opening a chat from the sidebar, such as a
pinned one or a dimmed one, leaves the project hidden. So does hiding the
project of the chat you have open.

Pinned projects and ChatGPT projects, including linked ones, are never hidden
automatically. You can still hide them yourself. Projects on a disconnected host
stay visible until Codex can read their chats.

Hiding changes the sidebar's project view, its Recents and Activity view. Pinned
chats, chats filed in the sidebar's custom sections, search, project pickers and
the sidebar's other ways to organize chats still show everything. The attention
marker on the Activity view button still counts hidden chats. Chats are never
archived or changed. If you reorder pinned items while a pinned project is
hidden, that project may return at another position.

## Colors

Projects are uncolored by default. Choose None, Auto, Blue, Green, Yellow, Red,
Pink, Purple, Gray, or **Custom…** from **Project color…** in a project's menu
or in the tweak's settings. The color applies to the folder icon and title, and
to the project's conversations in Activity, Recents and Pinned. Auto picks a
fixed color for each project. Background tints can be switched off.

Sidebar shortcuts, project headers and conversations show a hover background and
a stronger selection highlight on Desktop. Both follow the theme's foreground
color and contrast, and project tints layer over them.

The project dialog previews a color before **Apply** saves it. **Custom…** opens
the color picker from the Appearance settings and accepts six-digit hex values.

Projects linked to ChatGPT share the color of their local project.

## Chat icons

Choose **Chat icon…** in a chat's context menu, or in the menu of the title above
the open chat, to pick an emoji. It appears in front of that title and everywhere
the sidebar lists the chat, including Activity view. Open the picker again to
choose another emoji or **Clear** to remove it. The title text itself stays
unchanged, so the icon does not appear in search or on other devices.

ChatGPT chats and lists that the Departments tweak draws itself show no icons.
Windows has no flag emojis and shows their country letters.

## Settings storage

Choices are saved by project or chat ID in `storage/local.project-manager.json`
in the CodexDC user data directory and apply to all windows. Renaming a project
or chat keeps them, and projects with the same name have separate choices.

On its first start the tweak imports the colors and the background tint setting
from Project Colors, then deletes `storage/local.project-colors.json`.

## Implementation notes

The sidebar derives its projects, Recents and pinned items from one projection.
`project-visibility.js` runs in the page's main world and filters that
projection, so the sidebar's own limits still fill each list. Activity view has
its own list, which is filtered and refilled to its page size. The script asks
Codex's local chat catalog for the newest chat of each project and keeps the
answers in `localStorage`. Modules are found by their source, never by build hashes or
minified names. If Codex changes them, hiding stops, every project is shown and
the tweak's settings display the error.

The renderer's isolated world cannot reach live React state. `page-bridge.js`
reads conversation membership and loads the Appearance picker in the main world.
Recents and pinned conversations use the project that the sidebar resolved for
them, so chats that Codex keeps outside projects stay uncolored. Coloring uses
attributes and CSS without layout measurements.

Chat icons use Codex's emoji picker, which `page-bridge.js` loads the first time
it is needed. If Codex changes the picker, a message appears in its place and
saved icons stay visible. On Windows the menu entry is added to the menu in the
page. Where the operating system draws the menu, `page-bridge.js` adds the entry
to the list that Codex passes on.

Windows is the development platform. macOS needs validation in the real app.
Coloring was inspired by
[Bennett's UI Improvements](https://github.com/b-nnett/codex-plusplus-bennett-ui).
