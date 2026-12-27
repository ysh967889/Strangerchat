# Stranger Chat

## Chalane ke liye
    npm install
    npm run dev      # local
    npm run build    # production (dist/)

`.env` mein chahiye: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_CONTACT_EMAIL

## Folder structure
    src/
      main.js        sirf boot aur wiring
      core/          supabase client, config, shared state
      ui/            DOM helpers, dialog, screen switching, sound
      features/
        auth/        guest, login, signup, password reset, account
        rooms/       room, tabs, message bubble, reactions, reply, typing
        admin/       moderation panel, account deletion
        lobby, settings, profile, presence, users, dm, bugs
      styles/        CSS hisse mein (index.css se order tay hota hai)
    supabase/
      sql/           database scripts, number ke order mein
      functions/     edge functions
    docs/            roadmap

## Database setup
Naye project par `supabase/sql/` ki files 01 se 08 tak, SQL Editor mein ek ek karke chalayein.
Root folder mein purani SQL copies nahi hain: sirf `supabase/sql/` wali files canonical hain.
Chalte hue (live) database par inhe bina padhe dobara na chalayein: 01_setup.sql mein purani cheezein DROP hoti hain.

## Kahan kya badalna hai
- Room chat ka behaviour: `src/features/rooms/`
- Private chat: `src/features/dm.js`
- Login / signup: `src/features/auth/`
- Look: `src/styles/`
- Limits, fonts, colors, emojis: `src/core/config.js`


## Moderator bot aur 25-minute room clear (08_clear_and_bot.sql)
Room chat har 25 minute mein clear hoti hai. Private DM ko ye kabhi nahi chhoti.
Clear hone se pehle messages `stranger_room_archive` mein save hote hain; admin ke **History** tab mein dikhte hain.
Jis room mein user ka koi message nahi, wo clear nahi hota.

Ek baar ye steps:
1. Dashboard -> Database -> Extensions: `pg_cron` ON karein.
2. Dashboard -> Authentication -> Users -> Add user: `modbot@bot.local`, random password, Auto Confirm ON. UUID copy karein.
3. SQL Editor mein `select public.setup_bot('UUID-YAHAN');` chalayein.
4. Edge function deploy: `npx supabase functions deploy moderator-bot --no-verify-jwt`
   aur secret set karein: `npx supabase secrets set ANTHROPIC_API_KEY=...`
5. Dashboard -> Database -> Webhooks -> Create: table `stranger_room_msgs`, event `Insert`,
   type `Supabase Edge Functions`, function `moderator-bot`.

Bot active list mein hamesha dikhta hai (24x7). Room mein `@nova_modbot` likhne par wo jawab deta hai.

## .env
`.env.example` dekh kar apni `.env` banayein. Asli keys kabhi zip ya git mein na daalein.
