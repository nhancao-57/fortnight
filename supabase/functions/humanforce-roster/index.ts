import { parseRoster } from './calendar.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

function humanforceUrl(value: string) {
  const url = new URL(value.replace(/^webcal:/i, 'https:'));
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    (url.hostname !== 'humanforce.com' && !url.hostname.endsWith('.humanforce.com'))) {
    throw new Error('Expected a Humanforce HTTPS calendar link');
  }
  url.hash = '';
  return url;
}

async function readText(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) throw new Error('Missing body');
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function fetchRoster(url: URL) {
  const signal = AbortSignal.timeout(8000);
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await fetch(url, { redirect: 'manual', signal, headers: { Accept: 'text/calendar' } });
    if (response.ok) return readText(response.body, 512 * 1024);
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (response.status < 300 || response.status >= 400 || !location) break;
    url = humanforceUrl(new URL(location, url).href);
  }
  throw new Error('Calendar is unavailable');
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ message: 'Use POST.' }, 405);

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return reply({ message: 'Sign in to refresh Humanforce.' }, 401);
  try {
    const authUrl = new URL('/auth/v1/user', Deno.env.get('SUPABASE_URL'));
    if (authUrl.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]', 'kong'].includes(authUrl.hostname))
      throw new Error('Expected a secure auth endpoint');
    const user = await fetch(authUrl, {
      redirect: 'error',
      headers: { Authorization: authorization, apikey: Deno.env.get('SUPABASE_ANON_KEY')! },
      signal: AbortSignal.timeout(5000),
    });
    await user.body?.cancel();
    if (user.status === 401 || user.status === 403) {
      return reply({ message: 'Sign in again to refresh Humanforce.' }, 401);
    }
    if (!user.ok) throw new Error('Account verification unavailable');
  } catch {
    return reply({ message: 'Could not verify the Fortnight session. Try again.' }, 503);
  }

  let url: URL;
  try {
    const input = JSON.parse(await readText(request.body, 8192));
    if (typeof input?.url !== 'string') throw new Error('Missing URL');
    url = humanforceUrl(input.url.trim());
  } catch {
    return reply({ message: 'Paste the Humanforce calendar subscription link from the Work app.' }, 400);
  }

  try {
    return reply(await parseRoster(await fetchRoster(url)));
  } catch {
    return reply({ message: 'Could not read the Humanforce calendar. Check the link in the Work app and try again.' }, 502);
  }
});
