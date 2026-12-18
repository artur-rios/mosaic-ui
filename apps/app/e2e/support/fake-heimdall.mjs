// A stand-in for Heimdall in the end-to-end suite, run in its own container (support/environment.ts). It answers
// what mosaic-api asks Heimdall for, the way Heimdall's contract says: the readiness check, its published ES256 key
// set, and the invitation check, the registration, the sign-in and its two-factor challenge in one scope, with
// Heimdall's own messages.
//
// The journeys choose what happens through the values they type:
//   - a code starting with VALID- is valid until a registration uses it; any other is not;
//   - taken@example.com already has an account;
//   - an address starting with known. has an account with the password `correct horse battery`;
//   - an address starting with two-factor. has one too, with two-factor authentication: its sign-in is challenged,
//     and 246810, or the recovery code RECO-VERY-CODE-2468 once, answers the challenge;
//   - an address starting with heimdall-down@ makes the registration and the sign-in fail with a 500 (Heimdall
//     unavailable);
//   - an address starting with busy@ is refused for too many attempts, with Retry-After: 30.
//
// Google sign-in (UC-25 in Heimdall) takes the unsigned stand-in for a Google ID token that the journeys' fake
// Google page makes (sign-in-with-google.spec.ts): its payload's `sub`, `email`, `email_verified` and `nonce` are
// read as Google's, each token is accepted once, and the nonce must be the one sent with it. A Google account
// seen before signs in; a new one registers with a usable invitation code, and is refused without one, the scope
// being invite-only, in Heimdall's order (verified email, code, then the address). Its email chooses the rest, as
// above: known. and taken@example.com have a password account (409), unverified. is not verified by Google,
// google-off. finds Google sign-in off for the scope, and heimdall-down@ and busy@ answer as above.
//
// Mosaic's server reads the signed-in identity's own record after each sign-in, to copy its name and email (UC-07):
// GET /api/persons/{id} for a person, GET /api/scopes/{scopeId}/google-users/{id} for a Google user, each with that
// identity's token as the Bearer, and refused for any other. A person a known. or two-factor. address names is called
// Ada Lovelace; one that registered has the name it gave; a Google user has its token's name, or its email.
//
// Password recovery (UC-12 and UC-13 in Heimdall) answers every well-formed address alike, and "mails" a reset link,
// HEIMDALL_PASSWORD_RESET_URL?token=…, only to a person of the scope (known., two-factor., or one that registered),
// or, with `scopeAdmin: true`, only to the Scope Admin owning the scope (owner.), never a User of the same address
// (FR-PR-09 there).
// The journeys read the last link mailed to an address at GET /mailbox?email=…, which stands for their inbox and
// is not Heimdall's. Each token sets one new password; an unknown or used one is refused with Heimdall's messages.
// heimdall-down@ and busy@ answer the request as above.
//
// Heimdall's administrators sign in without a scope (UC-77): an address starting with owner. is the Scope Admin of
// Mosaic's scope, the server's owner, and one starting with other-owner. a Scope Admin of another scope, each with the
// password `correct horse battery`; any other address is refused as an administrator. An owner. address is also a
// User of the scope, another identity with the same address and password, as the journeys' User whose email is the
// owner's. An administrator's password recovery without a scope mails nothing the journeys read: Heimdall sends
// administrators to its own reset page.
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, verify as verifySignature } from 'node:crypto';
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { env, stdout } from 'node:process';
import { URLSearchParams } from 'node:url';

const SCOPE_ID = env.HEIMDALL_SCOPE_ID ?? '';
const ISSUER = env.HEIMDALL_TOKEN_ISSUER ?? '';
const AUDIENCE = env.HEIMDALL_TOKEN_AUDIENCE ?? '';
const PASSWORD_RESET_URL = env.HEIMDALL_PASSWORD_RESET_URL ?? '';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const { crv, x, y } = publicKey.export({ format: 'jwk' });
// RFC 7638: the key's id is the SHA-256 of its required members, in lexicographic order, without spaces.
const kid = createHash('sha256')
  .update(JSON.stringify({ crv, kty: 'EC', x, y }))
  .digest('base64url');
const jwks = JSON.stringify({ keys: [{ kty: 'EC', crv, x, y, kid, alg: 'ES256', use: 'sig' }] });

const KNOWN_PASSWORD = 'correct horse battery';
const KNOWN_NAME = 'Ada Lovelace';
const TWO_FACTOR_CODE = '246810';
const RECOVERY_CODE = 'RECO-VERY-CODE-2468';

/** email → { password, personId, twoFactor, name } */
const people = new Map([
  ['taken@example.com', { password: KNOWN_PASSWORD, personId: randomUUID(), twoFactor: false, name: KNOWN_NAME }],
]);
/** email → { password, personId, scopeIds }: Heimdall's administrators (owner., other-owner.). */
const admins = new Map();
const usedCodes = new Set();
/** challenge token → personId, until the challenge is answered. */
const challenges = new Map();
const spentRecoveryCodes = new Set();
/** Google subject → personId, once its Google user registered. */
const googleUsers = new Map();
/** A Google user's id → { name, email }, its own record. */
const googleProfiles = new Map();
const usedGoogleTokens = new Set();
/** reset token → { email, admin, used }: `admin` when the token is the Scope Admin's, not the User's. */
const resetTokens = new Map();
/** email → the last reset link mailed to it: the journeys' inbox. */
const mailbox = new Map();

/** The person behind an address: one that registered, or one the address names (known., two-factor., owner.). */
function person(email) {
  const named = email.startsWith('known.') || email.startsWith('two-factor.') || email.startsWith('owner.');
  if (!people.has(email) && named) {
    people.set(email, {
      password: KNOWN_PASSWORD,
      personId: randomUUID(),
      twoFactor: email.startsWith('two-factor.'),
      name: KNOWN_NAME,
    });
  }
  return people.get(email);
}

/** The administrator behind an address: the owner of Mosaic's scope (owner.) or of another (other-owner.). */
function admin(email) {
  if (!admins.has(email) && (email.startsWith('owner.') || email.startsWith('other-owner.'))) {
    admins.set(email, {
      password: KNOWN_PASSWORD,
      personId: randomUUID(),
      scopeIds: email.startsWith('owner.') ? SCOPE_ID : randomUUID(),
    });
  }
  return admins.get(email);
}

/** The administrator with this id, or undefined for a person of the scope. */
function adminWithId(personId) {
  return [...admins.values()].find((entry) => entry.personId === personId);
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(personId) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url({ alg: 'ES256', kid, typ: 'JWT' });
  const administrator = adminWithId(personId);
  const payload = base64url({
    id: personId,
    ...(administrator === undefined
      ? { role: '3', scopeId: SCOPE_ID }
      : { role: '2', ownedScopeIds: administrator.scopeIds }),
    name: 'E2E',
    iss: ISSUER,
    aud: AUDIENCE,
    nbf: now,
    iat: now,
    exp: now + 3600,
  });
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${signature.toString('base64url')}`;
}

function answer(response, status, data, { errors = [], messages = [], headers = {} } = {}) {
  response
    .writeHead(status, { 'content-type': 'application/json', ...headers })
    .end(JSON.stringify({ data, messages, errors, success: errors.length === 0 }));
}

function usable(body) {
  return (
    body.scopeId === SCOPE_ID &&
    typeof body.code === 'string' &&
    body.code.startsWith('VALID-') &&
    !usedCodes.has(body.code)
  );
}

function register(body, response) {
  const email = String(body.email ?? '');
  if (email.startsWith('heimdall-down@')) {
    response.writeHead(500).end();
    return;
  }
  if (email.startsWith('busy@')) {
    answer(response, 429, null, { errors: ['Too many requests.'], headers: { 'retry-after': '30' } });
    return;
  }
  const errors = [];
  if (String(body.name ?? '').trim() === '') errors.push('Name is required.');
  if (!email.includes('@')) errors.push('Email is not valid.');
  if (String(body.password ?? '').length < 8) errors.push('Password must be at least 8 characters.');
  if (errors.length > 0) {
    answer(response, 400, null, { errors });
    return;
  }
  if (!usable({ scopeId: body.scopeId, code: body.invitationCode })) {
    answer(response, 400, null, { errors: ['This invitation code is not valid.'] });
    return;
  }
  if (people.has(email)) {
    answer(response, 409, null, { errors: ['This address already has an account. Sign in instead.'] });
    return;
  }
  const personId = randomUUID();
  people.set(email, { password: body.password, personId, twoFactor: false, name: String(body.name).trim() });
  usedCodes.add(body.invitationCode);
  answer(response, 201, { personId }, { messages: ['Your account is ready. You can sign in now.'] });
}

function signedIn(response, personId) {
  answer(response, 200, {
    token: token(personId),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    emailVerified: false,
    requiresTwoFactor: false,
    challengeToken: null,
    availableMethods: [],
    processingRestricted: false,
  });
}

function signIn(body, response) {
  const email = String(body.email ?? '');
  if (email.startsWith('heimdall-down@')) {
    response.writeHead(500).end();
    return;
  }
  if (email.startsWith('busy@')) {
    answer(response, 429, null, { errors: ['Too many requests.'], headers: { 'retry-after': '30' } });
    return;
  }
  // An administrator signs in without a scope (UC-77).
  const someone = body.scopeId === undefined ? admin(email) : person(email);
  const inScope = body.scopeId === undefined || body.scopeId === SCOPE_ID;
  if (!inScope || someone === undefined || someone.password !== body.password) {
    answer(response, 401, null, { errors: ['Invalid credentials.'] });
    return;
  }
  if (someone.twoFactor === true) {
    const challengeToken = `challenge-${randomUUID()}`;
    challenges.set(challengeToken, someone.personId);
    answer(
      response,
      200,
      {
        token: null,
        requiresTwoFactor: true,
        challengeToken,
        availableMethods: ['App', 'Email'],
        processingRestricted: false,
      },
      { messages: ['Two-factor authentication is required.'] },
    );
    return;
  }
  signedIn(response, someone.personId);
}

function verify(body, response) {
  const personId = challenges.get(String(body.challengeToken ?? ''));
  if (personId === undefined) {
    answer(response, 401, null, { errors: ['The two-factor challenge is invalid or has expired. Log in again.'] });
    return;
  }
  const accepted =
    body.code === TWO_FACTOR_CODE ||
    (body.code == null && body.recoveryCode === RECOVERY_CODE && !spentRecoveryCodes.has(personId));
  if (!accepted) {
    answer(response, 401, null, { errors: ['The code or recovery code is missing, incorrect, or already used.'] });
    return;
  }
  if (body.code == null) {
    spentRecoveryCodes.add(personId);
  }
  challenges.delete(String(body.challengeToken));
  signedIn(response, personId);
}

/** The payload of the journeys' unsigned Google ID token, or null when it is not one. */
function googlePayload(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof payload.sub === 'string' && typeof payload.email === 'string' ? payload : null;
  } catch {
    return null;
  }
}

function googleSignIn(body, response) {
  const google = googlePayload(body.idToken);
  if (body.scopeId !== SCOPE_ID || google === null || usedGoogleTokens.has(body.idToken)) {
    answer(response, 401, null, { errors: ['Google authentication failed.'] });
    return;
  }
  usedGoogleTokens.add(body.idToken);
  if (google.nonce !== body.nonce) {
    answer(response, 401, null, { errors: ['Google authentication failed.'] });
    return;
  }
  const { email } = google;
  if (email.startsWith('heimdall-down@')) {
    response.writeHead(500).end();
    return;
  }
  if (email.startsWith('busy@')) {
    answer(response, 429, null, { errors: ['Too many requests.'], headers: { 'retry-after': '30' } });
    return;
  }
  if (email.startsWith('google-off.')) {
    answer(response, 403, null, { errors: ['Google sign-in is not available for this scope.'] });
    return;
  }
  const known = googleUsers.get(google.sub);
  if (known !== undefined) {
    signedIn(response, known);
    return;
  }
  if (google.email_verified !== true) {
    answer(response, 403, null, { errors: ['Google sign-up requires a verified email address.'] });
    return;
  }
  if (body.invitationCode == null) {
    answer(response, 403, null, { errors: ['This scope accepts registrations by invitation only.'] });
    return;
  }
  if (!usable({ scopeId: body.scopeId, code: body.invitationCode })) {
    answer(response, 400, null, { errors: ['This invitation code is not valid.'] });
    return;
  }
  if (person(email) !== undefined) {
    answer(response, 409, null, { errors: ['A person with this email already exists.'] });
    return;
  }
  usedCodes.add(body.invitationCode);
  const personId = randomUUID();
  googleUsers.set(google.sub, personId);
  googleProfiles.set(personId, { name: typeof google.name === 'string' ? google.name : email, email });
  signedIn(response, personId);
}

function requestPasswordReset(body, response) {
  const email = String(body.email ?? '');
  if (email.trim() === '') {
    answer(response, 400, null, { errors: ['Email is required.'] });
    return;
  }
  if (!email.includes('@')) {
    answer(response, 400, null, { errors: ['Email is not valid.'] });
    return;
  }
  if (email.startsWith('heimdall-down@')) {
    response.writeHead(500).end();
    return;
  }
  if (email.startsWith('busy@')) {
    answer(response, 429, null, { errors: ['Too many requests.'], headers: { 'retry-after': '30' } });
    return;
  }
  if (body.scopeId === undefined) {
    // An administrator's recovery without a scope: Heimdall mails a link to its own page, which no journey reads.
    answer(response, 200, {}, { messages: ['If the email exists, a reset link has been sent.'] });
    return;
  }
  const scopeAdmin = body.scopeAdmin === true;
  const someone = scopeAdmin ? admin(email) : person(email);
  if (body.scopeId === SCOPE_ID && someone !== undefined && (!scopeAdmin || someone.scopeIds === SCOPE_ID)) {
    const token = randomBytes(36).toString('base64url');
    resetTokens.set(token, { email, admin: scopeAdmin, used: false });
    mailbox.set(email, `${PASSWORD_RESET_URL}?token=${encodeURIComponent(token)}`);
  }
  answer(response, 200, {}, { messages: ['If the email exists, a reset link has been sent.'] });
}

function resetPassword(body, response) {
  const token = String(body.token ?? '');
  const password = String(body.newPassword ?? '');
  const errors = [];
  if (token.trim() === '') errors.push('Token is required.');
  if (password.trim() === '') errors.push('Password is required.');
  else if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (errors.length > 0) {
    answer(response, 400, null, { errors });
    return;
  }
  const issued = resetTokens.get(token);
  if (issued === undefined) {
    answer(response, 400, null, { errors: ['Invalid token.'] });
    return;
  }
  if (issued.used) {
    answer(response, 400, null, { errors: ['Token already used.'] });
    return;
  }
  issued.used = true;
  (issued.admin ? admins : people).get(issued.email).password = password;
  answer(response, 200, {}, { messages: ['Password reset successfully.'] });
}

/** The `id` of the Bearer token this fake signed, or null when there is none or it is not one of its own. */
function bearerId(request) {
  const [header, payload, signature] = String(request.headers.authorization ?? '')
    .replace(/^Bearer /u, '')
    .split('.');
  if (header === undefined || payload === undefined || signature === undefined) {
    return null;
  }
  const valid = verifySignature(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  return valid ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).id : null;
}

/** An identity reading its own record (Heimdall answers 401 without a token, and 403 for another's). */
function ownRecord(request, response, id, record) {
  const caller = bearerId(request);
  if (caller === null) {
    answer(response, 401, null, { errors: ['Unauthorized.'] });
    return;
  }
  if (caller !== id || record === undefined) {
    answer(response, 403, null, { errors: ['You are not authorized to view this person.'] });
    return;
  }
  answer(response, 200, { id, name: record.name, email: record.email });
}

const PERSON_PATH = /^\/api\/persons\/([0-9a-f-]{36})$/u;
const GOOGLE_USER_PATH = /^\/api\/scopes\/([0-9a-f-]{36})\/google-users\/([0-9a-f-]{36})$/u;

/** The person of the scope with this id, as its own record says it: name and email. */
function personRecord(id) {
  for (const [email, entry] of people) {
    if (entry.personId === id) {
      return { name: entry.name, email };
    }
  }
  for (const [email, entry] of admins) {
    if (entry.personId === id) {
      return { name: 'Grace Hopper', email };
    }
  }
  return undefined;
}

const ROUTES = {
  '/api/auth/invitations/check': (body, response) => {
    answer(response, 200, { valid: usable(body), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  },
  '/api/auth/register': register,
  '/api/auth/login': signIn,
  '/api/auth/2fa/verify': verify,
  '/api/auth/google': googleSignIn,
  '/api/auth/password-recovery': requestPasswordReset,
  '/api/auth/password-reset': resetPassword,
  '/api/auth/2fa/challenge/resend': (_body, response) => {
    answer(response, 200, null, { messages: ['If the challenge is still valid, a new code has been sent.'] });
  },
};

createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/healthcheck/ready') {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"Healthy"}');
    return;
  }
  if (request.method === 'GET' && request.url === '/.well-known/jwks.json') {
    response.writeHead(200, { 'content-type': 'application/json' }).end(jwks);
    return;
  }
  if (request.method === 'GET' && request.url?.startsWith('/mailbox?') === true) {
    const link = mailbox.get(new URLSearchParams(request.url.slice('/mailbox?'.length)).get('email') ?? '');
    response
      .writeHead(link === undefined ? 404 : 200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ link: link ?? null }));
    return;
  }
  const personPath = request.method === 'GET' ? PERSON_PATH.exec(request.url ?? '') : null;
  if (personPath !== null) {
    ownRecord(request, response, personPath[1], personRecord(personPath[1]));
    return;
  }
  const googleUserPath = request.method === 'GET' ? GOOGLE_USER_PATH.exec(request.url ?? '') : null;
  if (googleUserPath !== null) {
    const record = googleUserPath[1] === SCOPE_ID ? googleProfiles.get(googleUserPath[2]) : undefined;
    ownRecord(request, response, googleUserPath[2], record);
    return;
  }
  const route = request.method === 'POST' ? ROUTES[request.url ?? ''] : undefined;
  if (route === undefined) {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      response.writeHead(400).end();
      return;
    }
    route(body, response);
  });
}).listen(8080, () => {
  stdout.write('fake Heimdall listening on 8080\n');
});
