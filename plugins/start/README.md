# Start page

Gives kandev a simple first page:

- **Start**: a text box to describe a task, plus two lists, one of tasks
  waiting for you (question, plan, decision, stopped) and one of tasks
  working right now
- **Decision page**: what you asked for, the result or the plan, and buttons
  to act on it. Questions and stopped tasks open the chat instead.

The pictures use the [Berry](../../themes/berry) theme. It works with any other.

| Start | Decision |
|---|---|
| ![Start, dark](../../docs/start-dark.png) | ![Decision, dark](../../docs/start-decision.png) |

On a phone:

<img src="../../docs/start-phone.png" width="300" alt="Start on a phone, dark">

## The sidebar

The plugin adds Start, Board, Projects, Coordinator chat and More, and shows in words
where each task is ("Needs you", the step it is in, "Done"). It also hides the
Quick Chat and Quick terminal buttons, which are now under More.

To get the short menu in the picture, hide the entries you do not need in
Settings > Preferences > Layouts > Sidebar. They stay reachable under More. For
the plain task list, set the view to no grouping, show the repository and turn
the change counts off.

## Projects

Projects lists your repositories and says in words what is going on in each.
A project opens in its coordinator chat, and a switch at the top right changes
to a board with only that project's tasks.

![The board of one project](../../docs/project-board.png)

The first time, "Start the chat" creates a coordinator with the project's name
and the settings of your main coordinator. Keep the name: it is how the plugin
finds it. Your main coordinator is the first one that is not named after a
project.

## The decision page

- **Approve** moves the card one step on. Your workflow does the rest: the
  button says "commit and push" if the next step is of type work.
- **Ask for changes** moves it back to the building step with your text.
- **Try it** appears only if the repository has a dev script. It presses
  kandev's own preview button, which starts the script and opens the browser
  panel.

Opening kandev lands on Start. The board has its own entry, and reloading
it stays on the board.

The text box needs a coordinator in the workspace. Without one you can only
read the lists.

## What your workflow needs

- a step of type approval, where the card waits for you
- a next step of type work, whose agent commits and pushes
- the last message of the step before the approval is shown as the result.
  Ask the reviewer agent for a short summary there.

Tip: in kandev 0.111.0 a step that starts by reusing a sleeping session may
finish without moving on. Set the Build, Review and push steps to start a
new session.

## Limits

- Written for kandev 0.111.0.
- Uses kandev's own web API and WebSocket, which are not a documented plugin
  interface and can change.
- The lists refresh every 5 seconds, not live.
- A dev script must print its address for the preview to open.