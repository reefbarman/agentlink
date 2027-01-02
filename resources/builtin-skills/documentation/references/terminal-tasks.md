# Terminal tasks and quick buttons

Project tasks are saved shell commands you run with a click in the **AgentLink Terminal**. They live in `.agentlink/tasks.json` in the project folder. Every task appears in the terminal toolbar's **Tasks** menu. Pin a task to also show it as a button in the toolbar, for example Play, Test or Build.

The easiest way to set them up is to ask your agent: "Add terminal quick buttons for running the app, tests and build."

## File format

```json
{
  "tasks": [
    {
      "label": "Play",
      "command": "npm run dev",
      "icon": "play",
      "pinned": true
    },
    {
      "label": "Test",
      "command": "npm test",
      "cwd": "packages/app",
      "icon": "beaker",
      "pinned": true
    },
    { "label": "Clean", "command": "npm run clean" }
  ]
}
```

| Field     | Required | Meaning                                                                                                                  |
| --------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `label`   | Yes      | Name shown on the button and in the menu. Keep pinned labels to one or two short words; long ones are cut off.           |
| `command` | Yes      | Shell command to run.                                                                                                    |
| `cwd`     | No       | Folder to run in, relative to the project folder. It must exist inside the project. The default is the project folder.   |
| `icon`    | No       | A [codicon](https://microsoft.github.io/vscode-codicons/dist/codicon.html) name without a prefix. The default is `play`. |
| `pinned`  | No       | `true` shows the task as a toolbar button. The default is `false`.                                                       |

Common icons: `play`, `beaker` (tests), `tools` (build), `debug-alt`, `rocket` (deploy or release), `package`, `server`, `database`, `globe`, `refresh`, `trash` (clean), `checklist` (lint). A name that is not a codicon leaves the icon blank.

VS Code helps as you edit the file: press **Ctrl+Space** inside the quotes after `"icon":` to search every available icon name, and hover over a field to see what it does. Unknown icons, misspelled fields and missing required fields are underlined. Suggestions show icon names and descriptions, not pictures; the hover text for `icon` links to the gallery. This needs no `$schema` line.

- Buttons follow the order of the file. The first five pinned tasks get a button; the rest stay in the menu.
- The file is JSON, up to 256 KB and 100 tasks. Comments (`//` and `/* */`) are allowed, so you can comment out a task to keep it for later. Trailing commas also work, though VS Code underlines them. Commands cannot contain tabs or other control characters, apart from line breaks (`\n`). Problems are listed at the bottom of the **Tasks** menu.
- Buttons update as soon as the file is saved. No reload is needed.
- In a narrow panel, buttons show only their icon. Hover over one to see its name and command.

## What happens when you click

The first time you click a button, AgentLink shows the command and asks before running it. It asks again if that task's `label`, `command` or `cwd` changes, because an agent or a pulled commit could have edited the file. Approvals are stored on your machine for that workspace, not in the project. The check covers the text in `tasks.json`, not scripts the command calls: a changed `test` script in `package.json` does not ask again. Tasks chosen from the **Tasks** menu run without asking, because the menu shows the command.

Tasks run unsandboxed in your own shell, with your permissions, and only in a trusted workspace. Agents can edit the file but cannot click a button or start a task from it.

AgentLink reuses one of your terminals that is at a clean, idle prompt: the active tab if it qualifies, otherwise the most recently opened one. It never uses agent terminals, shells running a command, or shells with text already typed. If none is idle, it opens a new one.

When several projects are open, the buttons belong to the project of the active terminal.

## Setting up buttons as an agent

1. Read the existing `.agentlink/tasks.json`, if there is one, and keep its tasks and comments.
2. Find the project's real commands in its own files, such as `package.json` scripts, a `Makefile` or its README. Do not guess.
3. Add the tasks the user asked for, with short labels, fitting icons and `"pinned": true`. Pin an existing task instead of adding a duplicate.
4. Tell the user which buttons you added and the command behind each one, and that AgentLink will ask for confirmation on the first click.

## Availability

Terminal tasks need the AgentLink Terminal; see [its requirements](complete-reference.md#agentlink-terminal-requirements). The buttons are not available in the browser remote, Desktop or the CLI.
