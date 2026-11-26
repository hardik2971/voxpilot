/**
 * Thin Google REST client (OAuth 2.0, Calendar v3, Sheets v4, Drive v3) over fetch.
 * No SDK dependency; every call has a timeout and surfaces Google's error status/reason.
 */

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CALENDAR = 'https://www.googleapis.com/calendar/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3';

export class GoogleApiError extends Error {
  constructor(
    public status: number,
    public reason: string,
    message: string,
  ) {
    super(message);
  }
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

function errorFrom(status: number, json: any): GoogleApiError {
  const e = json?.error;
  const reason = typeof e === 'string' ? e : (e?.errors?.[0]?.reason ?? e?.status ?? 'error');
  const message = typeof e === 'string' ? (json.error_description ?? e) : (e?.message ?? `Google API error ${status}`);
  return new GoogleApiError(status, String(reason), `Google ${status}: ${String(message).slice(0, 300)}`);
}

export async function googleRequest<T = any>(accessToken: string, method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await readJson(res);
  if (!res.ok) throw errorFrom(res.status, json);
  return json as T;
}

async function postForm(url: string, form: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await readJson(res);
  if (!res.ok) throw errorFrom(res.status, json);
  return json;
}

// ---------------------------------------------------------------- OAuth 2.0

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
}

export function buildAuthUrl(p: { clientId: string; redirectUri: string; scopes: readonly string[]; state: string }) {
  const q = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    scope: p.scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: p.state,
  });
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

export function exchangeCode(p: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<GoogleTokens> {
  return postForm(GOOGLE_TOKEN_URL, { code: p.code, client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: p.redirectUri, grant_type: 'authorization_code' });
}

export function refreshAccessToken(p: { clientId: string; clientSecret: string; refreshToken: string }): Promise<GoogleTokens> {
  return postForm(GOOGLE_TOKEN_URL, { client_id: p.clientId, client_secret: p.clientSecret, refresh_token: p.refreshToken, grant_type: 'refresh_token' });
}

export async function revokeToken(token: string): Promise<void> {
  await postForm(GOOGLE_REVOKE_URL, { token });
}

export async function fetchUserEmail(accessToken: string): Promise<string | null> {
  const j = await googleRequest<{ email?: string }>(accessToken, 'GET', GOOGLE_USERINFO_URL);
  return j.email ?? null;
}

// ---------------------------------------------------------------- Calendar

export interface GoogleCalendarEvent {
  id: string;
  status?: string; // confirmed | tentative | cancelled
  updated?: string;
  summary?: string;
  description?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  extendedProperties?: { private?: Record<string, string> };
  htmlLink?: string;
}

export async function listCalendars(token: string): Promise<{ id: string; summary: string; primary: boolean; accessRole: string; timeZone?: string }[]> {
  const j = await googleRequest<{ items?: any[] }>(token, 'GET', `${CALENDAR}/users/me/calendarList?minAccessRole=writer&maxResults=250`);
  return (j.items ?? []).map((c) => ({ id: String(c.id), summary: String(c.summaryOverride ?? c.summary ?? c.id), primary: !!c.primary, accessRole: String(c.accessRole ?? ''), timeZone: c.timeZone }));
}

const cal = (calendarId: string) => `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events`;

export function insertEvent(token: string, calendarId: string, event: Partial<GoogleCalendarEvent>): Promise<GoogleCalendarEvent> {
  return googleRequest(token, 'POST', cal(calendarId), event);
}

export function patchEvent(token: string, calendarId: string, eventId: string, event: Partial<GoogleCalendarEvent>): Promise<GoogleCalendarEvent> {
  return googleRequest(token, 'PATCH', `${cal(calendarId)}/${encodeURIComponent(eventId)}`, event);
}

export async function deleteEvent(token: string, calendarId: string, eventId: string): Promise<void> {
  await googleRequest(token, 'DELETE', `${cal(calendarId)}/${encodeURIComponent(eventId)}?sendUpdates=none`);
}

/** Incremental sync: pass syncToken (from a previous nextSyncToken) or nothing for a full listing. 410 = token expired. */
export function listEvents(token: string, calendarId: string, opts: { syncToken?: string | null; pageToken?: string | null }): Promise<{ items?: GoogleCalendarEvent[]; nextPageToken?: string; nextSyncToken?: string }> {
  const q = new URLSearchParams({ showDeleted: 'true', singleEvents: 'true', maxResults: '250' });
  if (opts.syncToken) q.set('syncToken', opts.syncToken);
  if (opts.pageToken) q.set('pageToken', opts.pageToken);
  return googleRequest(token, 'GET', `${cal(calendarId)}?${q.toString()}`);
}

/** FreeBusy query (calendar.freebusy) — busy intervals of one calendar between timeMin and timeMax. */
export async function freeBusy(token: string, calendarId: string, timeMin: Date, timeMax: Date): Promise<{ start: string; end: string }[]> {
  const j = await googleRequest<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: { reason?: string }[] }> }>(token, 'POST', `${CALENDAR}/freeBusy`, {
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    items: [{ id: calendarId }],
  });
  const cal = j.calendars?.[calendarId] ?? Object.values(j.calendars ?? {})[0];
  if (cal?.errors?.length) throw new GoogleApiError(403, cal.errors[0]?.reason ?? 'error', `Google FreeBusy: ${cal.errors[0]?.reason ?? 'calendar error'}`);
  return cal?.busy ?? [];
}

// ---------------------------------------------------------------- Sheets / Drive

export async function listSpreadsheets(token: string, search: string): Promise<{ id: string; name: string; modifiedTime?: string }[]> {
  const parts = ["mimeType='application/vnd.google-apps.spreadsheet'", 'trashed=false'];
  const s = search.trim().replace(/['\\]/g, '');
  if (s) parts.push(`name contains '${s}'`);
  const q = new URLSearchParams({ q: parts.join(' and '), fields: 'files(id,name,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '25', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  const j = await googleRequest<{ files?: any[] }>(token, 'GET', `${DRIVE}/files?${q.toString()}`);
  return (j.files ?? []).map((f) => ({ id: String(f.id), name: String(f.name), modifiedTime: f.modifiedTime }));
}

export async function getSpreadsheetMeta(token: string, spreadsheetId: string): Promise<{ title: string; sheets: { sheetId: number; title: string }[] }> {
  const j = await googleRequest<any>(token, 'GET', `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties(sheetId,title)`);
  return { title: String(j.properties?.title ?? ''), sheets: (j.sheets ?? []).map((s: any) => ({ sheetId: Number(s.properties?.sheetId ?? 0), title: String(s.properties?.title ?? '') })) };
}

/** A1 range for a whole tab, quoting the name ('My sheet'!A1:Z1). */
export function a1(sheetName: string, range?: string) {
  const quoted = `'${sheetName.replace(/'/g, "''")}'`;
  return range ? `${quoted}!${range}` : quoted;
}

export async function getFirstRow(token: string, spreadsheetId: string, sheetName: string): Promise<unknown[]> {
  const j = await googleRequest<{ values?: unknown[][] }>(token, 'GET', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(a1(sheetName, 'A1:ZZ1'))}?majorDimension=ROWS`);
  return j.values?.[0] ?? [];
}

export function appendRows(token: string, spreadsheetId: string, sheetName: string, rows: unknown[][]): Promise<{ updates?: { updatedRange?: string; updatedRows?: number } }> {
  const q = new URLSearchParams({ valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS' });
  return googleRequest(token, 'POST', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(a1(sheetName))}:append?${q.toString()}`, { majorDimension: 'ROWS', values: rows });
}

export async function addSheetTab(token: string, spreadsheetId: string, title: string): Promise<void> {
  await googleRequest(token, 'POST', `${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { requests: [{ addSheet: { properties: { title } } }] });
}
