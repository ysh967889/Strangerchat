// modbot: room mein "@modbot" mention par AI se jawab deta hai.
// Trigger: Database Webhook on INSERT of stranger_room_msgs -> ye function.
// Secrets: ANTHROPIC_API_KEY (SUPABASE_URL aur SUPABASE_SERVICE_ROLE_KEY apne aap milte hain).
import { createClient } from 'npm:@supabase/supabase-js@2';

const MENTION = /@nova_modbot\b/i;
const MODEL = 'claude-haiku-5-5';
const SYSTEM = `Aap "nova_modbot" ho: Stranger Chat ke 24x7 moderator aur helper.
- Hinglish mein chhota, dostana jawab do (2-3 line, 300 characters se kam).
- Gaali, nafrat, harassment ko discourage karo aur report karne ko kaho.
- Kabhi bhi kisi ka phone, email, address ya personal info na do ya maango.
- Aap ek AI bot ho; agar koi poochhe to ye bataye.`;

const ok = (body = 'ok', status = 200) => new Response(body, { status });

Deno.serve(async (req) => {
  const payload = await req.json().catch(() => null);
  const rec = payload?.record;
  if (!rec || payload?.type !== 'INSERT' || !MENTION.test(String(rec.content ?? ''))) return ok('ignored');

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const { data: bot } = await admin.from('stranger_users').select('id, username').eq('is_bot', true).maybeSingle();
  if (!bot || rec.sender_id === bot.id) return ok('ignored');

  // loop guard: bot ne is room mein 5 second ke andar pehle hi reply diya ho to skip
  const { count } = await admin.from('stranger_room_msgs').select('id', { count: 'exact', head: true })
    .eq('sender_id', bot.id).eq('room_id', rec.room_id)
    .gte('created_at', new Date(Date.now() - 5000).toISOString());
  if ((count ?? 0) > 0) return ok('throttled');

  // room ka recent context
  const { data: ctx } = await admin.from('stranger_room_msgs')
    .select('content, sender_id').eq('room_id', rec.room_id).order('id', { ascending: false }).limit(12);
  const ids = [...new Set((ctx ?? []).map((m) => m.sender_id))];
  const { data: users } = await admin.from('stranger_users').select('id, username').in('id', ids);
  const name = new Map((users ?? []).map((u) => [u.id, u.username]));
  const transcript = (ctx ?? []).reverse()
    .map((m) => `@${name.get(m.sender_id) ?? 'user'}: ${m.content}`).join('\n');

  let reply = 'Abhi main jawab nahi de paa raha hoon. Thodi der baad try karein.';
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (apiKey) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 200,
          system: SYSTEM,
          messages: [{ role: 'user', content: `Room chat:\n${transcript}\n\nAapko mention kiya gaya: "${rec.content}"\nJawab do.` }],
        }),
      });
      const j = await r.json();
      const text = j?.content?.find?.((c: { type: string }) => c.type === 'text')?.text;
      if (text) reply = text;
    } catch (_) { /* fallback reply upar hai */ }
  }

  await admin.from('stranger_room_msgs').insert({
    room_id: rec.room_id,
    sender_id: bot.id,
    content: reply.trim().slice(0, 300),
  });
  return ok();
});
