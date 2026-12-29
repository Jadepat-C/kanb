# Help

A short tour of Kanb. Everything here is in the app already: open a board and try it.

## The basics

- **Boards** hold **columns**, and columns hold **cards**. Whoever creates a board is its Owner.
- Click a card to open it, or rest the mouse on it for a quick preview. A card has **Activity**, **Timesheet** and **Details** tabs.
- Drag a card to another column, or up and down inside one. On a phone or tablet, **press and hold** the card for a moment, then drag.
- **Right-click** a card, column, board or day (on a phone: press and hold) for the menu with every action.
- A board can be seen as **Board**, **Lanes** (swimlanes), **Calendar**, **Gantt** and **Analytics**. Choose the view at the top right of the board.

## Finished means "Done"

The bar next to the board name counts cards whose **status** is a finished one, wherever the card sits. Moving a card into a column does not finish it by itself unless the board links that column to a status (*Board settings → Statuses → Columns and statuses*). *Board settings → Statuses* decides which statuses count as finished.

## Writing in cards

The description works like Obsidian: Markdown shows formatted as you type, and the raw text only appears on the line you are editing.

- **Bold**, *italic*, ~~strikethrough~~, `code`, links, quotes, tables and checklists. Tick a checklist item and the card shows its progress (for example 1/3) on the board.
- Shortcuts: Ctrl+B, Ctrl+I, Ctrl+E (code), Ctrl+K (link).
- Paste a screenshot (Ctrl+V) or drop an image into the text: it is uploaded and shown inline.
- Changes save by themselves a moment after you stop typing.

## Statuses, priority, labels, people and dates

- **Status** is the coloured dot. Statuses belong to the board.
- **Priority** is 0 to 3 stars. **Labels** belong to the board too.
- **People**: the **owner** (who the card belongs to, the creator by default) and any number of **assignees**. Both are chosen from the board's members.
- **Start** and **due** dates: overdue cards turn red, and finished cards are never overdue. A card can also **wait for** other cards; on the Gantt chart that is an arrow, red when the schedule clashes.

## Finding things

- **Ctrl+K** (or the search box at the top) searches every board you can see by title, description or card number (`#12`). Before you type, it lists the cards you opened last.
- On a board, **Filter cards…** narrows what you see in every view. **Filters** adds status, priority, label, due date and people.
- The **Calendar** in the top bar shows the cards of all your boards. **My day** on the Boards page lists what needs doing today.

## Working together

- Comment at the bottom of a card (Markdown and pasted images work). **Ctrl+Enter** posts it. Type **@** and a name to mention someone.
- Every change is logged on the **Activity** tab, and changes from other people appear live.
- You are notified when you are assigned, mentioned, when someone comments on your cards, and when your cards are due soon or overdue. The **bell** shows them. **Profile → Notifications** chooses where else they go (email, browser, Discord, Slack, Teams, LINE and more, as far as your admin allows).

## Time

- The **Timesheet** tab of a card holds the timer, time entered by hand and the estimate.
- Your running timer shows at the top of every page.

## Templates and recurring cards

- Save any card as a **template** from its menu, then use it from a column's menu or the **New card** dialog.
- **Recurring cards** (*Board settings → Templates*) create a card from a template every day, week or month.

## Your calendar app

**Profile → Calendar feed** gives you a private link. Subscribe to it in Google, Apple or Outlook Calendar and your due dates appear there. Keep the link private: anyone who has it can see those titles and dates.

## Your account

Your picture (top right) opens the menu with **Profile**, language and theme.

- **Account:** name, picture, colour, contact details and which language and theme you prefer.
- **Security:** change your password and turn on **two-factor sign-in** with an authenticator app. Keep the recovery codes somewhere safe.
- Hover a name or picture anywhere to see that person's **profile card**.

## Archive, export and delete

- **Archive** hides a card, column or board but keeps everything. Restore from *Board settings → Archive*, or *Boards → Archived*.
- **Export** a board from *Board settings → General* as a spreadsheet (CSV), full data (JSON), or everything with the attached files (ZIP).
- **Delete permanently** removes it for good, including comments, history and the stored files. It cannot be undone.

## On a phone or tablet

- Press and hold a card, then drag it. A normal swipe scrolls.
- In an open card, **⋯** at the top has every action of the right-click menu.
- Install Kanb like an app: in your browser's menu choose *Add to Home Screen* or *Install app*. On an iPhone or iPad this is also what lets Kanb send notifications.

## Keyboard shortcuts

| Keys | What it does |
|---|---|
| Ctrl+K | Search everything (in the editor: insert a link) |
| Enter | Open the focused card |
| Ctrl+Enter | Post a comment |
| Ctrl+B / I / E | Bold / italic / code |
| Esc | Close a dialog or menu |

## People, roles and permissions

- Accounts are created by a **super admin** (*Admin → Users*), unless your organisation allows sign-up.
- In *Board settings → Members* you add people with a role: *Owner, Admin, Editor, Commenter* or *Viewer*. *Roles & permissions* lists what each role may do, and you can make your own roles.
- Departments group people; department admins manage their members on the **Department** page.

Developers: the [API reference](/help/api) lists every endpoint.
