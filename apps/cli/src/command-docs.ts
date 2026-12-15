// What each command answers with --json (FR-CL-03, NFR-24, UC-70), its fields named as they come; `[…]` is a list.
// A read also says whether it answered from this device's data because its sync did not finish (FR-CL-09, AF-05):
// `outOfDate` is added to its result. `mosaic <command> --help` prints the shape, and a test holds every command to
// having one.

export interface CommandDoc {
  /** The result's shape on stdout. */
  readonly json: string;
  /** A read: its result carries `outOfDate`. */
  readonly read?: true;
}

export const COMMAND_DOCS: Readonly<Record<string, CommandDoc>> = {
  about: { json: '{"version","dataDir","schemaVersion","migrationsApplied","server","keychain","secureStorage"}' },
  account: {
    json: '{"name","email","createdAt","plan","storage":{"storedBytes","quotaBytes","itemBytes"},"current","receivedAt"}',
    read: true,
  },
  'account close': { json: '{"closed"}' },
  'admin grant': {
    json: '{"server","email","granted":true,"plan","endsAt","replaced","subscription"}, or with --remove {"server","email","removed":true,"vaultDeletesAt","subscription"}',
  },
  'drawing rename': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'drawing move': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'attachment rename': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'attachment move': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'attachment delete': { json: '{"kind","path","trashedAt","files":[…],"folders":[…],"unpinned","synced"}' },
  calendar: { json: '{"from","to","entries":[…]}', read: true },
  'calendar refresh': { json: '{"refreshed":[{"subscription","error"}]}' },
  'calendar subscribe': {
    json: '{"subscription":{"id","name","color","fetched","refreshedAt","outOfDate","failure","address"?},"synced"}',
  },
  'calendar subscriptions': {
    json: '{"subscriptions":[{"id","name","color","fetched","refreshedAt","outOfDate","failure","address"?}]}',
    read: true,
  },
  'calendar unsubscribe': {
    json: '{"subscription":{"id","name","color","fetched","refreshedAt","outOfDate","failure","address"?},"synced"}',
  },
  'device add': { json: '{"approved","deviceKind","requester":{"name","platform","client"},"fingerprint"}' },
  'device list': {
    json: '{"devices":[{"id","name","platform","client","kind","projects":[…]|null,"projectNames":[…]|null,"signedInAt","lastActiveAt","current"}],"keysDue":{"vaultKey","contentKeyIds":[…],"retiringKeyIds"?:[…]|null,"claim"?}|null}',
  },
  'device projects': {
    json: '{"deviceId","name","projects":[{"keyId","projectId","name"}],"added":[{"keyId","projectId","name"}],"removed":[{"keyId","projectId","name"}],"keyReplacements":[{"keyId","state"}],"left"?:{"keyIds":[…],"reason"}|null,"deviceRemoval"?:{"removed","deviceId","name","keyReplacement","keysDue","reEncrypted"?,"recoveryKey"?}|null}',
  },
  'device remove': {
    json: '{"removed","deviceId","name","keyReplacement","keysDue":{"vaultKey","contentKeyIds":[…],"retiringKeyIds"?:[…]|null,"claim"?},"reEncrypted"?,"recoveryKey"?}',
  },
  'diagram list': { json: '{"path","diagrams":[{"number","line","type"}]}', read: true },
  'diagram export': { json: '{"path","number","format","output","bytes"}' },
  'drawing create': { json: '{"itemId","path","synced"}' },
  'drawing delete': { json: '{"kind","path","trashedAt","files":[…],"folders":[…],"unpinned","synced"}' },
  'drawing export': { json: '{"path","format","output","bytes"}' },
  'drawing list': { json: '{"drawings":[{"path","itemId"}]}', read: true },
  'dropbox connect': { json: '{"connected","url"?,"next":[…]}' },
  'dropbox disconnect': { json: '{"revoked"}' },
  'event add': {
    json: '{"event":{"id","title","allDay","start","end","place","notes","reminders":[…],"repeat"},"occurrence"?:{"occurrence","title","allDay","start","end","place","notes","reminders":[…],"changed"}|null,"scope","synced"}',
  },
  'event delete': { json: '{"id","title","scope","occurrence"?,"synced"}' },
  'event edit': {
    json: '{"event":{"id","title","allDay","start","end","place","notes","reminders":[…],"repeat"},"occurrence"?:{"occurrence","title","allDay","start","end","place","notes","reminders":[…],"changed"}|null,"scope","synced"}',
  },
  'event show': {
    json: '{"event":{"id","title","allDay","start","end","place","notes","reminders":[…],"repeat"},"occurrence"?:{"occurrence","title","allDay","start","end","place","notes","reminders":[…],"changed"}|null}',
    read: true,
  },
  focus: {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"synced"}',
    read: true,
  },
  'focus break': {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"stopped":[{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"}],"synced"}',
  },
  'focus history': {
    json: '{"period","totalSeconds","sessions","days":[…],"projects":[…],"workItems":[…]}',
    read: true,
  },
  'focus pause': {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"synced"}',
  },
  'focus resume': {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"synced"}',
  },
  'focus settings': {
    json: '{"settings":{"focusMinutes","shortBreakMinutes","longBreakMinutes","sessionsBeforeLongBreak"},"changed":["focusMinutes"|"shortBreakMinutes"|"longBreakMinutes"|"sessionsBeforeLongBreak"],"synced"}',
  },
  'focus start': {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"stopped":[{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"}],"synced"}',
  },
  'focus stop': {
    json: '{"session":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"},"synced"}',
  },
  'folder create': { json: '{"itemId","path","synced"}' },
  'folder delete': { json: '{"kind","path","trashedAt","files":[…],"folders":[…],"unpinned","synced"}' },
  'folder move': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'folder rename': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'forgot-password': { json: '{"requested","owner"?}' },
  'history device': {
    json: '{"device":{"id","name","agent","removed","current"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'history issue': {
    json: '{"item":{"id","kind","name","reference","exists","inTrash"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'history milestone': {
    json: '{"item":{"id","kind","name","reference","exists","inTrash"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'history project': {
    json: '{"item":{"id","kind","name","reference","exists","inTrash"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'history task': {
    json: '{"item":{"id","kind","name","reference","exists","inTrash"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'history undo': {
    json: '{"undone":{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"},"synced"}',
  },
  'history view': {
    json: '{"item":{"id","kind","name","reference","exists","inTrash"},"entries":[{"id","item","device","at","action","undoing","changes":[…],"comment","undoes","undoneBy"}],"more"}',
    read: true,
  },
  'index rebuild': {
    json: '{"files","added":[…],"changed":[…],"moved":[{"from","to"}],"trashed":[…],"forgotten":[…],"waiting":[…],"unreadable":[{"path","reason"}]}',
  },
  init: {
    json: '{"keeping","joined","next":[…],"paired"?:{"paired","accountId","deviceId","deviceKind","contentKeyIds":[…],"fingerprint"},"signedIn"?:{"accountId","deviceId","hasVault"},"unlocked"?:{"unlocked","alreadyUnlocked"},"recoveryKey"?,"url"?}',
  },
  'issue close': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","from":{"column","closeReason"},"synced"}',
  },
  'issue comment': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"comment":{"id","issueId","body","device","createdAt","editedAt","mayChange"},"synced"}',
  },
  'issue comment delete': {
    json: '{"comment":{"id","issueId","body","device","createdAt","editedAt","mayChange"},"synced"}',
  },
  'issue comment edit': {
    json: '{"comment":{"id","issueId","body","device","createdAt","editedAt","mayChange"},"changed","synced"}',
  },
  'issue comments': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"comments":[{"id","issueId","body","device","createdAt","editedAt","mayChange"}]}',
    read: true,
  },
  'issue create': {
    json: '{"created","workItem":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"draft","synced"}',
  },
  'issue edit': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"movedFrom":{"reference","id","key","name"}|null,"synced"}',
  },
  'issue reopen': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","from":{"column","closeReason"},"synced"}',
  },
  'issue list': {
    json: '{"issues":[{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"}]}',
    read: true,
  },
  'issue delete': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"trashedAt","synced"}',
  },
  'issue show': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"focusSessions"}',
    read: true,
  },
  'issue subtask add': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'issue subtask check': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'issue subtask move': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'issue subtask remove': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'issue subtask rename': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'issue subtask uncheck': {
    json: '{"issue":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced","action","subtask":{"id","number","from"?}}',
  },
  'keys replace': { json: '{"keyReplacement","vaultKey","reEncrypted","recoveryKey"?}' },
  'milestone close': {
    json: '{"milestone":{"id","project","title","description","dueDate","closed","closedAt","progress"},"action","changed","synced"}',
  },
  'milestone create': {
    json: '{"milestone":{"id","project","title","description","dueDate","closed","closedAt","progress"},"action","changed","synced"}',
  },
  'milestone delete': {
    json: '{"milestone":{"id","project","title","description","dueDate","closed","closedAt","progress"},"trashedAt","issues","synced"}',
  },
  'milestone edit': {
    json: '{"milestone":{"id","project","title","description","dueDate","closed","closedAt","progress"},"action","changed","synced"}',
  },
  'milestone list': {
    json: '{"project":{"id","key","name"},"milestones":[{"id","project","title","description","dueDate","closed","closedAt","progress"}]}',
    read: true,
  },
  'milestone reopen': {
    json: '{"milestone":{"id","project","title","description","dueDate","closed","closedAt","progress"},"action","changed","synced"}',
  },
  move: { json: '{"keeping","items","recoveryKey"?}' },
  'move cancel': { json: '{"address","items","resumable"}' },
  'move follow': { json: '{"keeping","outcome"}' },
  'move status': {
    json: '{"underWay":{"address","from","to","uploaded"}|null,"moved":{"movedAt","deviceId","deviceName","kind","address"}|null}',
  },
  'note attach': { json: '{"itemId","path","note","embed","synced"}' },
  'note attachments-folder': { json: '{"folder"}' },
  'note backlinks': { json: '{"path","backlinks":[{"source","links":[…]}]}', read: true },
  'note conflicts': { json: '{"files":[{"path","kind","copies":[…]}]}', read: true },
  'note create': { json: '{"itemId","path","synced"}' },
  'note delete': { json: '{"kind","path","trashedAt","files":[…],"folders":[…],"unpinned","synced"}' },
  'note edit': { json: '{"itemId","path","changed","outcome","conflictCopy","synced"}' },
  'note links': {
    json: '{"path","links":[{"syntax","embed","path","subpath","display","target","line"}]}',
    read: true,
  },
  'note move': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'note pin': { json: '{"itemId","path","pinned","changed","synced"}' },
  'note list': { json: '{"notes":[{"path","itemId","title"}]}', read: true },
  'note show': { json: '{"itemId","path","title","text"}', read: true },
  'note pinned': { json: '{"notes":[{"itemId","path","title"}]}', read: true },
  'note rename': { json: '{"kind","from","to","moved":[{"from","to"}],"updated":[…],"links","synced"}' },
  'note search': { json: '{"tag","total","results":[{"path","title","context","line"}]}', read: true },
  'note tags': { json: '{"tags":[{"tag","notes"}]}', read: true },
  'note templates': { json: '{"folder","templates":[…]}' },
  'note templates-folder': { json: '{"folder"}' },
  'note unpin': { json: '{"itemId","path","pinned","changed","synced"}' },
  pair: { json: '{"paired","accountId","deviceId","deviceKind","contentKeyIds":[…],"fingerprint"}' },
  plans: {
    json: '{"server","paymentsEnabled","usdBeforeTax","plans":[{"plan","name","storageBytes","itemBytes","prices":[{"period","usdCents","brlCents"}]}],"limits":{"quotaBytes","itemBytes"}|null}',
  },
  subscribe: { json: '{"server","plan","period","transactionId","checkoutUrl","browserOpened"}' },
  subscription: {
    json: '{"server","paymentsEnabled","subscription":{"source","plan","period","status","active","currentPeriodEndsAt","scheduledChange":{"plan","period","effectiveAt","excessBytes"}|null,"paysWithPix"}|null,"firstPaidAt","vaultDeletesAt","vaultDeletedAt"}',
  },
  'subscription change': {
    json: '{"server","plan","period","when","effectiveAt","chargeNow":{"amountMinor","currency","at"}|null,"renewal":{"amountMinor","currency","at"}|null,"subscription":{…}|null}',
  },
  'subscription portal': {
    json: '{"server","overview","cancel","updatePaymentMethod","opened","browserOpened","refundUntil"}',
  },
  'subscription keep': {
    json: '{"server","subscription":{"source","plan","period","status","active","currentPeriodEndsAt","scheduledChange","paysWithPix"}|null}',
  },
  'project column add': {
    json: '{"column":{"id","name","position","workItems"},"synced","project":{"id","key","name"},"columns":[{"id","name","position","workItems"}]}',
  },
  'project column list': {
    json: '{"project":{"id","key","name"},"columns":[{"id","name","position","workItems"}]}',
    read: true,
  },
  'project column move': {
    json: '{"column":{"id","name","position","workItems"},"previous":{"position"},"synced","project":{"id","key","name"},"columns":[{"id","name","position","workItems"}]}',
  },
  'project column remove': {
    json: '{"removed":{"id","name"},"movedTo":{"id","name","position","workItems"},"movedWorkItems","synced","project":{"id","key","name"},"columns":[{"id","name","position","workItems"}]}',
  },
  'project column rename': {
    json: '{"column":{"id","name","position","workItems"},"previous":{"name"},"synced","project":{"id","key","name"},"columns":[{"id","name","position","workItems"}]}',
  },
  'project create': {
    json: '{"project":{"id","kind","name","key","inbox","openWorkItems"},"board":{"view","columns":[…]},"synced"}',
  },
  'project delete': {
    json: '{"project":{"id","kind","name","key","inbox","openWorkItems"},"trashedAt","held":{"workItems","milestones"},"movedTo":{"id","kind","name","key","inbox","openWorkItems"}|null,"synced"}',
  },
  'project list': { json: '{"projects":[{"id","kind","name","key","inbox","openWorkItems"}]}', read: true },
  'project rename': {
    json: '{"project":{"id","kind","name","key","inbox","openWorkItems"},"previous":{"name","key"},"synced"}',
  },
  register: { json: '{"accountId","deviceId","hasVault"}' },
  'reset-password': { json: '{"passwordChanged","vaultPassphraseChanged"}' },
  'session renew': { json: '{"accountId","deviceId","accessTokenExpiresAt","renewalTokenExpiresAt"}' },
  'sign-in': { json: '{"accountId","deviceId","hasVault"}, or with --resend-code {"resent":true}' },
  'sign-out': { json: '{"signedOut","serverSession"}' },
  sync: { json: '{"status","pulled","pushed","merged","conflictCopies","rejected","pending","items"}' },
  'sync status': {
    json: '{"items","pending","rejected","failures":[{"itemId","name","reason"}],"unreadable":[{"path","reason"}]}',
  },
  'task create': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"synced"}',
  },
  'task delete': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"trashedAt","synced"}',
  },
  'task done': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","from":{"column","place","done"},"place","of","next":{"task","dueDate"}|null,"synced"}',
  },
  'task edit': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"movedFrom":{"id","key","name"}|null,"synced"}',
  },
  'task from-line': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"note":{"path","line"},"rewritten","split","synced"}',
  },
  'task list': {
    json: '{"tasks":[{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"}]}',
    read: true,
  },
  'task move': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","from":{"column","place","done"},"place","of","next":{"task","dueDate"}|null,"synced"}',
  },
  'task reopen': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","from":{"column","place","done"},"place","of","next":{"task","dueDate"}|null,"synced"}',
  },
  'task repeat': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","changed","dueDateSet","synced"}',
  },
  'task reschedule': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"from","changed","synced"}',
  },
  'task show': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"focusSessions"}',
    read: true,
  },
  'task subtask add': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  'task subtask check': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  'task subtask move': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  'task subtask remove': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  'task subtask rename': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  'task subtask uncheck': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","subtask":{"id","number","from"?},"synced"}',
  },
  today: {
    json: '{"date","due":[{"id","title","project","dueDate","dueTime","overdue"}],"planned":[{"id","title","project","plannedFor","earlier"}],"suggestions":[{"id","title","project","reason","date"}],"recentNotes":[{"itemId","path","title","changedAt"}]|null,"pinnedNotes":[{"itemId","path","title"}]|null,"focus":{"id","kind","workItem","state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"}|null,"milestones":[{"id","title","project","dueDate","overdue","progress","issues":[…]}]}',
    read: true,
  },
  'today add': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","synced"}',
  },
  'today remove': {
    json: '{"task":{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"},"action","synced"}',
  },
  'trash delete': {
    json: '{"id","kind","path","files":[…],"folders":[…],"synced","restoredElsewhere":[…]}',
  },
  'trash empty': { json: '{"entries":[{"id","kind","path"}],"synced","restoredElsewhere":[…]}' },
  'trash list': {
    json: '{"entries":[{"id","kind","path","trashedAt","purgeAt","daysLeft","expired","files":[…],"folders":[…],"project"?,"task"?,"event"?,"milestone"?}]}',
    read: true,
  },
  'trash restore': {
    json: '{"id","kind","from","path","files":[…],"folders":[…],"renamed":[{"from","to"}],"project"?:{"kind","key","fromKey"}|null,"task"?:{"project","column","inbox","issue","projectRestored","moved","reference"}|null,"event"?:{"date","time","repeats"}|null,"milestone"?:{"project","projectRestored","moved"}|null,"synced"}',
  },
  'vault change-passphrase': { json: '{"changed"}' },
  'vault recover': { json: '{"recovered"}' },
  'vault unlock': { json: '{"unlocked","alreadyUnlocked"}' },
  'vault upload-again': { json: '{"items","recoveryKey"}' },
  'view add': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"action","changed","previous":{"name","type"}|null,"synced"}',
  },
  'view delete': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"deletedAt","synced"}',
  },
  'view edit': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"action","changed","previous":{"name","type"}|null,"synced"}',
  },
  'view list': {
    json: '{"project":{"id","key","name"},"views":[{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null}],"opening"}',
    read: true,
  },
  'view rename': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"action","changed","previous":{"name","type"}|null,"synced"}',
  },
  'view show': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"groups":[{"name","workItems":[…]}],"undated":[{"id","project","column","position","title","description","startDate","dueDate","dueTime","tags":[…],"estimate","done","links":[…],"subtasks":[…],"recurrence","plannedFor","kind","number","reference","closeReason","milestone"}]|null,"fields":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null,"count"}',
    read: true,
  },
  'view type': {
    json: '{"view":{"id","project","name","type","position","filter","filters","sorting","grouping","columns":["number"|"due"|"title"|"state"|"column"|"start"|"tags"|"milestone"|"estimate"]|null},"action","changed","previous":{"name","type"}|null,"synced"}',
  },
};

/** The examples of the commands that hold others, of the CLI itself, and of the few that had none in their help. */
export const MORE_EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  '': ['mosaic init', 'mosaic today --json', 'mosaic task list --project home', 'mosaic help issue comment'],
  about: ['mosaic about', 'mosaic about --json'],
  admin: ['mosaic admin grant grace@example.com --plan sync-plus --until 2099-12-31'],
  attachment: ['mosaic attachment delete Attachments/scan.png', 'mosaic attachment move Attachments/scan.png Archive'],
  device: ['mosaic device list', 'mosaic device add --kind agent --project <projectId>'],
  diagram: ['mosaic diagram list Work/Plan', 'mosaic diagram export Work/Plan --number 2 --format png'],
  drawing: ['mosaic drawing list', 'mosaic drawing export Sketches/Plan --format png'],
  dropbox: ['mosaic dropbox connect', 'mosaic dropbox disconnect --json'],
  event: ['mosaic event add Standup --start 2027-01-04T09:00 --end 2027-01-04T09:15', 'mosaic event show 3f2a91c4'],
  folder: ['mosaic folder create Projects', 'mosaic folder move Work Archive'],
  history: ['mosaic history issue app#12', 'mosaic history undo 5d1c0a7e'],
  index: ['mosaic index rebuild --json'],
  issue: ['mosaic issue create app --title "Fix the login"', 'mosaic issue show app#12 --json'],
  'issue subtask': ['mosaic issue subtask add app#12 "Write a test"', 'mosaic issue subtask check app#12 1'],
  keys: ['mosaic keys replace'],
  milestone: ['mosaic milestone list app', 'mosaic milestone create app --title Beta'],
  'move cancel': ['mosaic move cancel', 'mosaic move cancel --json'],
  'move status': ['mosaic move status', 'mosaic move status --json'],
  note: ['mosaic note create Ideas', 'mosaic note search weekly plan'],
  project: ['mosaic project list', 'mosaic project create --kind normal "Home renovation"'],
  'project column': ['mosaic project column list home', 'mosaic project column add home Review'],
  session: ['mosaic session renew --json'],
  task: ['mosaic task create "Paint the hall" --project home', 'mosaic task list --json'],
  'task subtask': ['mosaic task subtask add 3f2a91c4 "Buy paint"', 'mosaic task subtask check 3f2a91c4 1'],
  trash: ['mosaic trash list', 'mosaic trash restore Ideas.md --json'],
  vault: ['mosaic vault unlock', 'mosaic vault change-passphrase'],
  view: ['mosaic view list home', 'mosaic view show home "Due soon"'],
};
