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
Naye project par `supabase/sql/` ki files 01 se 10 tak, SQL Editor mein ek ek karke chalayein.
Chalte hue (live) database par inhe bina padhe dobara na chalayein: 01_setup.sql mein purani cheezein DROP hoti hain.

## Kahan kya badalna hai
- Room chat ka behaviour: `src/features/rooms/`
- Private chat: `src/features/dm.js`
- Login / signup: `src/features/auth/`
- Look: `src/styles/`
- Limits, fonts, colors, emojis: `src/core/config.js`
