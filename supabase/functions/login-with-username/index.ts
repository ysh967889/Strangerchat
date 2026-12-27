// Username + password se login. Email server par hi lookup hoti hai,
// browser ko kabhi kisi user ka email nahi milta.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',   // production mein apni site ka domain daalein
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);

  let input: { username?: unknown; password?: unknown };
  try {
    input = await req.json();
  } catch {
    return reply({ error: 'bad_request' }, 400);
  }

  const username = String(input.username ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');
  if (!USERNAME_RE.test(username) || !password || password.length > 72) {
    return reply({ error: 'invalid_credentials' }, 401);
  }

  const url = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };

  // 1) username se user id (service role, RLS bypass)
  const admin = createClient(url, serviceKey, opts);
  const { data: row } = await admin
    .from('stranger_users').select('id, banned').eq('username', username).maybeSingle();
  if (!row || row.banned) return reply({ error: 'invalid_credentials' }, 401);

  // 2) user id se email (auth.users se, public table mein email nahi hai)
  const { data: au, error: auErr } = await admin.auth.admin.getUserById(row.id);
  const email = au?.user?.email;
  if (auErr || !email) return reply({ error: 'invalid_credentials' }, 401);

  // 3) email + password se normal login
  const client = createClient(url, anonKey, opts);
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    if (error?.message?.toLowerCase().includes('not confirmed')) {
      return reply({ error: 'email_not_confirmed' }, 401);
    }
    return reply({ error: 'invalid_credentials' }, 401);
  }

  return reply({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
});
