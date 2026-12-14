// A local fake of the Dropbox HTTP API (UC-57; Testing Specification §8.2): what Mosaic's Dropbox remote reaches,
// answering as Dropbox documents it (https://www.dropbox.com/developers/documentation/http/documentation), so that the
// core's tests and the end-to-end journeys never reach the internet. It holds one app folder per account, in memory,
// and serves the official SDK through its `fetch` option:
//
//   https://api.dropboxapi.com/oauth2/token           the code exchange (PKCE, S256) and the refresh grant
//   https://api.dropboxapi.com/2/auth/token/revoke    revokes the access token and its refresh token
//   https://api.dropboxapi.com/2/files/…              get_metadata, delete_v2, list_folder (+ /continue, /get_latest_cursor)
//   https://api.dropboxapi.com/2/users/get_space_usage
//   https://content.dropboxapi.com/2/files/upload     modes add, overwrite and update (on a rev), autorename false
//   https://content.dropboxapi.com/2/files/download   with Range
//   https://notify.dropboxapi.com/2/files/list_folder/longpoll   held until a change or the timeout
//
// Its controls stand for what a test cannot ask of Dropbox: issuing an authorization code as the consent page would,
// limiting requests (429 with Retry-After), filling an account, expiring or revoking tokens. Paths are matched without
// case, as Dropbox matches them.

export const FAKE_DROPBOX_API = 'https://api.dropboxapi.com';
export const FAKE_DROPBOX_CONTENT = 'https://content.dropboxapi.com';
export const FAKE_DROPBOX_NOTIFY = 'https://notify.dropboxapi.com';

/** How long an access token lasts, as Dropbox's short-lived tokens do: four hours. */
const ACCESS_TOKEN_SECONDS = 14_400;

interface StoredFile {
  pathDisplay: string;
  bytes: Uint8Array;
  rev: string;
  id: string;
  serverModified: string;
}

interface Change {
  seq: number;
  pathLower: string;
}

interface Account {
  id: string;
  files: Map<string, StoredFile>;
  changes: Change[];
  seq: number;
  allocated: number;
  waiters: Set<() => void>;
}

interface IssuedCode {
  accountId: string;
  clientId: string;
  challenge: string;
  redirectUri: string | null;
}

export interface FakeDropboxOptions {
  /** The app key the fake accepts. */
  appKey?: string;
  /** The current time: Date.now by default. */
  now?: () => number;
  /** Scales a long poll's timeout (1: as asked), so that unit tests do not wait 30 seconds. */
  longpollScale?: number;
}

export interface AuthorizeRequest {
  clientId: string;
  codeChallenge: string;
  codeChallengeMethod?: string;
  redirectUri?: string | null;
  /** The account that consents; a new one when absent. */
  accountId?: string;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? 'null' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** A 409 route error, as Dropbox answers one: its summary and its tagged union. */
function routeError(summary: string, error: unknown): Response {
  return json(409, { error_summary: summary, error });
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

function randomHex(bytes: number): string {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function s256(verifier: string): Promise<string> {
  return base64Url(
    new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
}

function name(pathDisplay: string): string {
  return pathDisplay.slice(pathDisplay.lastIndexOf('/') + 1);
}

/** A file's metadata as Dropbox answers it. */
function fileMetadata(file: StoredFile, tagged: boolean) {
  return {
    ...(tagged ? { '.tag': 'file' } : {}),
    name: name(file.pathDisplay),
    path_lower: file.pathDisplay.toLowerCase(),
    path_display: file.pathDisplay,
    id: file.id,
    client_modified: file.serverModified,
    server_modified: file.serverModified,
    rev: file.rev,
    size: file.bytes.length,
    is_downloadable: true,
  };
}

/** A path Dropbox takes: empty for the root, else starting with a slash and not ending with one. */
function validPath(path: unknown): path is string {
  return typeof path === 'string' && (path === '' || (path.startsWith('/') && !path.endsWith('/')));
}

export class FakeDropbox {
  readonly appKey: string;
  private readonly now: () => number;
  private readonly longpollScale: number;
  private readonly accounts = new Map<string, Account>();
  private readonly codes = new Map<string, IssuedCode>();
  private readonly accessTokens = new Map<string, { accountId: string; expiresAt: number; refresh: string }>();
  private readonly refreshTokens = new Map<string, string>();
  private limited: { count: number; retryAfter: number } | null = null;
  private failNext: { count: number; status: number; hosts: Set<string> | null } | null = null;
  private counter = 0;
  private backoff: number | null = null;
  /** Every request answered, by path, for tests that check what was asked. */
  readonly requests: { path: string; arg: Record<string, unknown> | null }[] = [];

  constructor(options: FakeDropboxOptions = {}) {
    this.appKey = options.appKey ?? 'fake-dropbox-app-key';
    this.now = options.now ?? (() => Date.now());
    this.longpollScale = options.longpollScale ?? 1;
  }

  /** The SDK's fetch: every request to Dropbox's hosts, answered here. */
  readonly fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    this.handle(new Request(input, init));

  // Controls ----------------------------------------------------------------------------------------------------------

  /** A new, empty account, its app folder empty, with `allocated` bytes of space (2 GB by default). */
  createAccount(allocated = 2 * 1024 ** 3): string {
    this.counter += 1;
    const id = `dbid:fake-${this.counter.toString().padStart(4, '0')}-${randomHex(4)}`;
    this.accounts.set(id, { id, files: new Map(), changes: [], seq: 0, allocated, waiters: new Set() });
    return id;
  }

  /**
   * The consent page: the account (a new one unless named) allows the app, and Dropbox answers an authorization code,
   * bound to the PKCE challenge and the redirect address, valid once.
   */
  authorize(request: AuthorizeRequest): { code: string; accountId: string } {
    if (request.clientId !== this.appKey) {
      throw new Error(`The fake knows no app key ${request.clientId}.`);
    }
    if ((request.codeChallengeMethod ?? 'S256') !== 'S256') {
      throw new Error('The fake takes S256 challenges only.');
    }
    const accountId = request.accountId ?? this.createAccount();
    const code = `code-${randomHex(16)}`;
    this.codes.set(code, {
      accountId,
      clientId: request.clientId,
      challenge: request.codeChallenge,
      redirectUri: request.redirectUri ?? null,
    });
    return { code, accountId };
  }

  /** The consent page given the authorization address the app opened: its query read as Dropbox reads it. */
  authorizeUrl(
    url: string,
    accountId?: string,
  ): { code: string; accountId: string; state: string | null; redirectUri: string | null } {
    const query = new URL(url).searchParams;
    const issued = this.authorize({
      clientId: query.get('client_id') ?? '',
      codeChallenge: query.get('code_challenge') ?? '',
      codeChallengeMethod: query.get('code_challenge_method') ?? 'S256',
      redirectUri: query.get('redirect_uri'),
      accountId,
    });
    return { ...issued, state: query.get('state'), redirectUri: query.get('redirect_uri') };
  }

  /**
   * Tokens for `accountId` (a new account when absent), as a completed sign-in would have them: what a test hands the
   * Dropbox client without going through the consent page.
   */
  issueTokens(accountId?: string): { accessToken: string; expiresAt: number; refreshToken: string; accountId: string } {
    const account = accountId ?? this.createAccount();
    this.account(account);
    const refresh = `refresh-${randomHex(16)}`;
    this.refreshTokens.set(refresh, account);
    const access = this.issueAccess(account, refresh);
    return {
      accessToken: access.access_token,
      expiresAt: this.now() + access.expires_in * 1000,
      refreshToken: refresh,
      accountId: account,
    };
  }

  /** The next `count` API requests are refused with 429, asking to wait `retryAfter` seconds. */
  limitRequests(count: number, retryAfter: number): void {
    this.limited = { count, retryAfter };
  }

  /** The next `count` requests to `hosts` (every host when absent) answer `status`, as a Dropbox outage does. */
  failRequests(count: number, status: number, hosts?: ('api' | 'content' | 'notify' | 'oauth')[]): void {
    this.failNext = { count, status, hosts: hosts === undefined ? null : new Set(hosts) };
  }

  /** The next long poll answers at once, asking to wait `seconds` before the next one (FR-SY-26). */
  backoffNextLongpoll(seconds: number): void {
    this.backoff = seconds;
  }

  /** The account's space: `allocated` bytes in all. */
  setAllocation(accountId: string, allocated: number): void {
    this.account(accountId).allocated = allocated;
  }

  /** Every access token expires now: the next request with one is refused, and the SDK refreshes it. */
  expireAccessTokens(): void {
    for (const token of this.accessTokens.values()) {
      token.expiresAt = 0;
    }
  }

  /** The account's every token is revoked, as when the User removes the app in Dropbox's settings. */
  revokeTokens(accountId: string): void {
    for (const [token, held] of this.accessTokens) {
      if (held.accountId === accountId) {
        this.accessTokens.delete(token);
      }
    }
    for (const [token, owner] of this.refreshTokens) {
      if (owner === accountId) {
        this.refreshTokens.delete(token);
      }
    }
  }

  /** Whether the account holds a token, access or refresh, still valid. */
  hasTokens(accountId: string): boolean {
    return [...this.refreshTokens.values()].includes(accountId);
  }

  /** The app folder's files, by their path as displayed, sorted. */
  paths(accountId: string): string[] {
    return [...this.account(accountId).files.values()].map((file) => file.pathDisplay).sort();
  }

  /** A file's bytes, or null. */
  file(accountId: string, path: string): Uint8Array | null {
    return this.account(accountId).files.get(path.toLowerCase())?.bytes ?? null;
  }

  /** Writes a file as another program would, outside the API. */
  put(accountId: string, path: string, bytes: Uint8Array): void {
    this.store(this.account(accountId), path, bytes);
  }

  /** Removes a file as another program would. */
  remove(accountId: string, path: string): void {
    const account = this.account(accountId);
    if (account.files.delete(path.toLowerCase())) {
      this.changed(account, path.toLowerCase());
    }
  }

  /** The accounts that hold any file. */
  accountIds(): string[] {
    return [...this.accounts.keys()];
  }

  // The API ------------------------------------------------------------------------------------------------------------

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const host = url.origin;
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }
    const kind =
      url.pathname === '/oauth2/token'
        ? 'oauth'
        : host === FAKE_DROPBOX_CONTENT
          ? 'content'
          : host === FAKE_DROPBOX_NOTIFY
            ? 'notify'
            : 'api';
    if (this.failNext !== null && (this.failNext.hosts === null || this.failNext.hosts.has(kind))) {
      const { status } = this.failNext;
      this.failNext.count -= 1;
      if (this.failNext.count <= 0) {
        this.failNext = null;
      }
      return new Response('Service unavailable', { status });
    }
    if (kind === 'oauth') {
      return this.token(url, request);
    }
    if (this.limited !== null) {
      const { retryAfter } = this.limited;
      this.limited.count -= 1;
      if (this.limited.count <= 0) {
        this.limited = null;
      }
      return json(
        429,
        {
          error_summary: 'too_many_requests/',
          error: { reason: { '.tag': 'too_many_requests' }, retry_after: retryAfter },
        },
        { 'Retry-After': String(retryAfter) },
      );
    }
    const path = url.pathname.replace(/^\/2\//u, '');
    if (kind === 'notify') {
      return path === 'files/list_folder/longpoll'
        ? this.longpoll(await this.jsonArg(request), request.signal)
        : json(404, null);
    }
    if (path === 'auth/token/revoke') {
      const token = this.bearer(request);
      if (token instanceof Response) {
        return token;
      }
      this.accessTokens.delete(token.token);
      this.refreshTokens.delete(token.refresh);
      return json(200, null);
    }
    const caller = this.bearer(request);
    if (caller instanceof Response) {
      return caller;
    }
    const account = this.account(caller.accountId);
    if (kind === 'content') {
      const arg = this.headerArg(request);
      this.requests.push({ path, arg });
      if (arg === null) {
        return new Response('Error in call: missing Dropbox-API-Arg', { status: 400 });
      }
      if (path === 'files/upload') {
        return this.upload(account, arg, new Uint8Array(await request.arrayBuffer()));
      }
      if (path === 'files/download') {
        return this.download(account, arg, request.headers.get('Range'));
      }
      return json(404, null);
    }
    const arg = await this.jsonArg(request);
    this.requests.push({ path, arg });
    switch (path) {
      case 'files/get_metadata':
        return this.getMetadata(account, arg);
      case 'files/delete_v2':
        return this.delete(account, arg);
      case 'files/list_folder':
        return this.listFolder(account, arg);
      case 'files/list_folder/continue':
        return this.listContinue(account, arg);
      case 'files/list_folder/get_latest_cursor':
        return json(200, {
          cursor: this.cursor(
            account,
            typeof arg?.path === 'string' ? arg.path : '',
            arg?.recursive === true,
            account.seq,
          ),
        });
      case 'users/get_space_usage':
        return json(200, {
          used: this.used(account),
          allocation: { '.tag': 'individual', allocated: account.allocated },
        });
      default:
        return json(404, null);
    }
  }

  private account(accountId: string): Account {
    const account = this.accounts.get(accountId);
    if (account === undefined) {
      throw new Error(`The fake has no account ${accountId}.`);
    }
    return account;
  }

  private used(account: Account): number {
    return [...account.files.values()].reduce((sum, file) => sum + file.bytes.length, 0);
  }

  private async token(url: URL, request: Request): Promise<Response> {
    // The SDK sends the grant's parameters in the query; a form body is read too, as Dropbox reads both.
    const params = new URLSearchParams(url.search);
    const body = await request.text();
    if (body !== '' && !body.startsWith('{')) {
      for (const [key, value] of new URLSearchParams(body)) {
        params.set(key, value);
      }
    }
    const invalid = (description: string) => json(400, { error: 'invalid_grant', error_description: description });
    if (params.get('client_id') !== this.appKey) {
      return json(400, { error: 'invalid_client', error_description: 'Invalid client_id' });
    }
    if (params.get('grant_type') === 'authorization_code') {
      const code = params.get('code') ?? '';
      const issued = this.codes.get(code);
      this.codes.delete(code);
      if (issued === undefined) {
        return invalid("code doesn't exist or has expired");
      }
      if ((await s256(params.get('code_verifier') ?? '')) !== issued.challenge) {
        return invalid('invalid code verifier');
      }
      if ((params.get('redirect_uri') ?? null) !== issued.redirectUri) {
        return invalid('redirect_uri mismatch');
      }
      const refresh = `refresh-${randomHex(16)}`;
      this.refreshTokens.set(refresh, issued.accountId);
      return json(200, {
        ...this.issueAccess(issued.accountId, refresh),
        refresh_token: refresh,
        scope: 'account_info.read files.content.read files.content.write files.metadata.read',
        uid: issued.accountId.slice(5),
        account_id: issued.accountId,
      });
    }
    if (params.get('grant_type') === 'refresh_token') {
      const refresh = params.get('refresh_token') ?? '';
      const accountId = this.refreshTokens.get(refresh);
      if (accountId === undefined) {
        return invalid('refresh token is invalid or revoked');
      }
      return json(200, this.issueAccess(accountId, refresh));
    }
    return json(400, { error: 'unsupported_grant_type' });
  }

  private issueAccess(accountId: string, refresh: string) {
    const token = `access-${randomHex(16)}`;
    this.accessTokens.set(token, { accountId, expiresAt: this.now() + ACCESS_TOKEN_SECONDS * 1000, refresh });
    return { access_token: token, token_type: 'bearer', expires_in: ACCESS_TOKEN_SECONDS };
  }

  private bearer(request: Request): Response | { token: string; accountId: string; refresh: string } {
    const header = request.headers.get('Authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const held = this.accessTokens.get(token);
    if (held === undefined) {
      return json(401, { error_summary: 'invalid_access_token/', error: { '.tag': 'invalid_access_token' } });
    }
    if (held.expiresAt <= this.now()) {
      return json(401, { error_summary: 'expired_access_token/', error: { '.tag': 'expired_access_token' } });
    }
    return { token, accountId: held.accountId, refresh: held.refresh };
  }

  private headerArg(request: Request): Record<string, unknown> | null {
    const header = request.headers.get('Dropbox-API-Arg');
    if (header === null) {
      return null;
    }
    try {
      return JSON.parse(header) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private async jsonArg(request: Request): Promise<Record<string, unknown> | null> {
    const text = await request.text();
    if (text === '' || text === 'null') {
      return null;
    }
    return JSON.parse(text) as Record<string, unknown>;
  }

  private store(account: Account, path: string, bytes: Uint8Array): StoredFile {
    const lower = path.toLowerCase();
    const previous = account.files.get(lower);
    const file: StoredFile = {
      pathDisplay: previous?.pathDisplay ?? path,
      bytes: bytes.slice(),
      rev: randomHex(9) + '0',
      id: previous?.id ?? `id:${randomHex(8)}`,
      serverModified: new Date(Math.floor(this.now() / 1000) * 1000).toISOString().replace('.000', ''),
    };
    account.files.set(lower, file);
    this.changed(account, lower);
    return file;
  }

  private changed(account: Account, pathLower: string): void {
    account.seq += 1;
    account.changes.push({ seq: account.seq, pathLower });
    for (const wake of [...account.waiters]) {
      wake();
    }
  }

  private upload(account: Account, arg: Record<string, unknown>, bytes: Uint8Array): Response {
    const { path, mode = 'add', autorename = false } = arg as { path?: unknown; mode?: unknown; autorename?: unknown };
    if (!validPath(path) || path === '') {
      return routeError('path/malformed_path/', { '.tag': 'path', reason: { '.tag': 'malformed_path' } });
    }
    if (autorename !== false) {
      throw new Error('Mosaic never uploads with autorename.');
    }
    const lower = path.toLowerCase();
    const current = account.files.get(lower);
    const conflict = () =>
      routeError('path/conflict/file/', {
        '.tag': 'path',
        reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } },
        upload_session_id: randomHex(8),
      });
    const tag = typeof mode === 'string' ? mode : (mode as { '.tag'?: unknown })['.tag'];
    if (tag === 'add') {
      if (current !== undefined) {
        return conflict();
      }
    } else if (tag === 'update') {
      const rev = (mode as { update?: unknown }).update;
      if (current === undefined || current.rev !== rev) {
        return conflict();
      }
    } else if (tag !== 'overwrite') {
      return new Response('Error in call: unknown write mode', { status: 400 });
    }
    // A folder of the path's parents that is a file, or a file where a folder is: a conflict too.
    for (const other of account.files.keys()) {
      if (other.startsWith(`${lower}/`) || lower.startsWith(`${other}/`)) {
        return conflict();
      }
    }
    if (this.used(account) - (current?.bytes.length ?? 0) + bytes.length > account.allocated) {
      return routeError('path/insufficient_space/', {
        '.tag': 'path',
        reason: { '.tag': 'insufficient_space' },
        upload_session_id: randomHex(8),
      });
    }
    return json(200, fileMetadata(this.store(account, path, bytes), false));
  }

  private download(account: Account, arg: Record<string, unknown>, range: string | null): Response {
    const path = arg.path;
    const file = typeof path === 'string' ? account.files.get(path.toLowerCase()) : undefined;
    if (file === undefined) {
      return routeError('path/not_found/', { '.tag': 'path', path: { '.tag': 'not_found' } });
    }
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Result': JSON.stringify(fileMetadata(file, false)),
    };
    const match = range === null ? null : /^bytes=(\d+)-(\d*)$/u.exec(range);
    if (match !== null) {
      const start = Number(match[1]);
      const end = match[2] === '' ? file.bytes.length - 1 : Math.min(Number(match[2]), file.bytes.length - 1);
      if (start >= file.bytes.length) {
        return new Response(null, { status: 416, headers });
      }
      return new Response(file.bytes.slice(start, end + 1), {
        status: 206,
        headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${file.bytes.length}` },
      });
    }
    return new Response(file.bytes.slice(), { status: 200, headers });
  }

  private getMetadata(account: Account, arg: Record<string, unknown> | null): Response {
    const path = arg?.path;
    if (!validPath(path)) {
      return new Response('Error in call: path', { status: 400 });
    }
    const lower = path.toLowerCase();
    const file = account.files.get(lower);
    if (file !== undefined) {
      return json(200, fileMetadata(file, true));
    }
    if (path === '' || [...account.files.keys()].some((each) => each.startsWith(`${lower}/`))) {
      return json(200, { '.tag': 'folder', name: name(path), path_lower: lower, path_display: path, id: 'id:folder' });
    }
    return routeError('path/not_found/', { '.tag': 'path', path: { '.tag': 'not_found' } });
  }

  private delete(account: Account, arg: Record<string, unknown> | null): Response {
    const path = arg?.path;
    if (!validPath(path) || path === '') {
      return new Response('Error in call: path', { status: 400 });
    }
    const lower = path.toLowerCase();
    const file = account.files.get(lower);
    if (file === undefined) {
      return routeError('path_lookup/not_found/', { '.tag': 'path_lookup', path_lookup: { '.tag': 'not_found' } });
    }
    const parentRev = arg?.parent_rev;
    if (typeof parentRev === 'string' && parentRev !== file.rev) {
      return routeError('path_lookup/not_found/', { '.tag': 'path_lookup', path_lookup: { '.tag': 'not_found' } });
    }
    account.files.delete(lower);
    this.changed(account, lower);
    return json(200, { metadata: fileMetadata(file, true) });
  }

  private cursor(account: Account, path: string, recursive: boolean, seq: number): string {
    return btoa(JSON.stringify({ a: account.id, p: path.toLowerCase(), r: recursive, s: seq }));
  }

  private readCursor(cursor: unknown): { a: string; p: string; r: boolean; s: number } | null {
    if (typeof cursor !== 'string') {
      return null;
    }
    try {
      return JSON.parse(atob(cursor)) as { a: string; p: string; r: boolean; s: number };
    } catch {
      return null;
    }
  }

  private within(pathLower: string, folder: string, recursive: boolean): boolean {
    const prefix = folder === '' ? '/' : `${folder}/`;
    return pathLower.startsWith(prefix) && (recursive || !pathLower.slice(prefix.length).includes('/'));
  }

  private listFolder(account: Account, arg: Record<string, unknown> | null): Response {
    const path = arg?.path;
    if (!validPath(path)) {
      return new Response('Error in call: path', { status: 400 });
    }
    const folder = path.toLowerCase();
    const recursive = arg?.recursive === true;
    if (
      folder !== '' &&
      !account.files.has(folder) &&
      ![...account.files.keys()].some((each) => each.startsWith(`${folder}/`))
    ) {
      return routeError('path/not_found/', { '.tag': 'path', path: { '.tag': 'not_found' } });
    }
    const files = [...account.files.entries()].filter(([lower]) => this.within(lower, folder, recursive));
    const folders = new Set<string>();
    for (const [lower] of files) {
      const parts = lower.split('/').slice(1, -1);
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const each = `/${parts.slice(0, depth).join('/')}`;
        if (each !== folder && this.within(each, folder, recursive)) {
          folders.add(each);
        }
      }
    }
    const entries = [
      ...[...folders].sort().map((lower) => ({
        '.tag': 'folder',
        name: name(lower),
        path_lower: lower,
        path_display: lower,
        id: 'id:folder',
      })),
      ...files.map(([, file]) => fileMetadata(file, true)),
    ];
    // Pages of 2 000 entries, as Dropbox pages them at most; the cursor of the last says where the listing stands.
    const limit = typeof arg?.limit === 'number' ? arg.limit : 2000;
    return this.page(account, entries, 0, limit, path, recursive);
  }

  private page(
    account: Account,
    entries: unknown[],
    offset: number,
    limit: number,
    path: string,
    recursive: boolean,
  ): Response {
    const slice = entries.slice(offset, offset + limit);
    const more = offset + limit < entries.length;
    const cursor = more
      ? btoa(
          JSON.stringify({
            a: account.id,
            p: path.toLowerCase(),
            r: recursive,
            s: account.seq,
            o: offset + limit,
            l: limit,
          }),
        )
      : this.cursor(account, path, recursive, account.seq);
    if (more) {
      this.pages.set(cursor, entries);
    }
    return json(200, { entries: slice, cursor, has_more: more });
  }

  private readonly pages = new Map<string, unknown[]>();

  private listContinue(account: Account, arg: Record<string, unknown> | null): Response {
    const cursor = arg?.cursor;
    const paged = typeof cursor === 'string' ? this.pages.get(cursor) : undefined;
    const read: { a: string; p: string; r: boolean; s: number; o?: number; l?: number } | null =
      this.readCursor(cursor);
    if (read?.a !== account.id) {
      return routeError('reset/', { '.tag': 'reset' });
    }
    if (paged !== undefined && read.o !== undefined && read.l !== undefined) {
      this.pages.delete(cursor as string);
      return this.page(account, paged, read.o, read.l, read.p, read.r);
    }
    const changed = new Set(
      account.changes
        .filter((change) => change.seq > read.s && this.within(change.pathLower, read.p, read.r))
        .map((change) => change.pathLower),
    );
    const entries = [...changed].sort().map((lower) => {
      const file = account.files.get(lower);
      return file === undefined
        ? { '.tag': 'deleted', name: name(lower), path_lower: lower, path_display: lower }
        : fileMetadata(file, true);
    });
    return json(200, { entries, cursor: this.cursor(account, read.p, read.r, account.seq), has_more: false });
  }

  private longpoll(arg: Record<string, unknown> | null, signal: AbortSignal): Promise<Response> {
    const read = this.readCursor(arg?.cursor);
    const account = read === null ? undefined : this.accounts.get(read.a);
    if (read === null || account === undefined) {
      return Promise.resolve(routeError('reset/', { '.tag': 'reset' }));
    }
    if (this.backoff !== null) {
      const backoff = this.backoff;
      this.backoff = null;
      return Promise.resolve(json(200, { changes: false, backoff }));
    }
    const timeout = typeof arg?.timeout === 'number' ? arg.timeout : 30;
    const pending = () =>
      account.changes.some((change) => change.seq > read.s && this.within(change.pathLower, read.p, read.r));
    if (pending()) {
      return Promise.resolve(json(200, { changes: true }));
    }
    return new Promise((resolve, reject) => {
      const wake = () => {
        if (pending()) {
          finish(true);
        }
      };
      const timer = setTimeout(
        () => {
          finish(false);
        },
        timeout * 1000 * this.longpollScale,
      );
      const finish = (changes: boolean) => {
        clearTimeout(timer);
        account.waiters.delete(wake);
        resolve(json(200, { changes }));
      };
      account.waiters.add(wake);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        account.waiters.delete(wake);
        reject(new DOMException('The long poll was aborted.', 'AbortError'));
      });
    });
  }
}
