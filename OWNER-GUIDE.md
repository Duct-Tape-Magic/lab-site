# Owner guide — Lab Site

## First-time setup (one afternoon, done once)

1. **Supabase.** Create a new organization on the Pro plan (keep the knife site's free organization separate), then a project named `lab-site`. Leave the spend cap ON. In Project Settings → API copy the Project URL and the publishable (anon) key.
2. **Database.** Open SQL Editor, paste all of `supabase/schema.sql`, run it. It creates every table, security rule, storage bucket, and statistics function.
3. **Admin account.** Authentication → Users → Add user (your email + a strong password; turn on MFA for your Supabase login too). Then in SQL Editor run, with your email:
   ```sql
   update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb where email = 'you@example.com';
   ```
4. **Connect the site.** In `index.html`, near the top of the `<script>`, set `SUPABASE_URL` and `SUPABASE_KEY` in `CONFIG`.
5. **GitHub.** Create a public repo named `lab-site`, push this folder, enable Pages (Settings → Pages → Deploy from branch `main`, root). Add two repository secrets (Settings → Secrets and variables → Actions): `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Run the `content-snapshot` workflow once by hand (Actions tab) to confirm it works.
6. **Domain.** Buy the domain, add it under Settings → Pages → Custom domain, follow GitHub's DNS instructions, tick "Enforce HTTPS". Optional: host the DNS on Cloudflare (free) for an extra caching layer.
7. **Alerts.** Create a free UptimeRobot account and add monitors (5-minute interval, email alerts) for the site URL and for `https://<project>.supabase.co/rest/v1/site_content?select=key&limit=1&apikey=<publishable key>`. Subscribe to status.supabase.com and githubstatus.com.

## Everyday use

- **Log in:** click the small ⚙ at the top right, enter your admin email and password. A dark admin bar appears.
- **Add a folder:** admin bar → + Folder. Folders can sit inside other folders. "Show in navigation" off makes a folder reachable only by its link.
- **View as student:** the admin bar's "View as student" button shows the site exactly as a student sees it (no edit buttons, no drafts). A small "Back to admin mode" pill in the corner returns you.
- **Theme picker:** everyone can pick Original, Paper or Graphite (dark) for themselves from the footer, or from their account page. It follows a signed-in student between devices. The Design panel still sets the site default that "Site default" means.
- **Get help:** tick "Show a Get help button" in a lab's edit form. Signed-in students can send you a question from the lab page; you see it under Help in the admin bar (with a count), and the admins you ticked in that lab's edit form get an email from help@ohschemlabs.com within seconds (tick nobody for panel-only). Reply there and the student sees it on the lab page instantly, or as a banner next time. Mark resolved when done. Every label and the email subject/recipients are in Site text under "Get help".
- **Photos:** a logged-in student's photos are saved to their account as well as their browser, so a cleared browser or a new device gets them back on login. Visitors without a login keep photos in the browser only. When you review a student's entries, their photos show too.
- **Staying logged in:** students stay logged in until they have not opened the site for a year (the longest Supabase allows short of never), so in practice a login lasts until they log out, you give the seat a new code or remove it, or you close the class. Admins are signed out after 24 hours without touching the site. The setting is in the Supabase dashboard: Authentication → Sessions → Inactivity timeout (8760 hours); it covers every account.
- **Editing a lab students have started:** the site checks saved student work before it lets you save. Removing a question, table, or photo slot, renaming a block's permanent name, or changing a table's columns makes that saved work invisible (it stays in the database, but nobody can see it on the site). You get a warning naming the block and how many students are affected; cancel and rethink unless you mean it. Rewording a question, moving blocks around, and adding new blocks are always safe. Deleting a lab or a seat that has saved work asks you to type DELETE.
- **Arrange the page:** folders and labs share one order on the home page and inside each folder, so a lab can sit before a folder. In admin mode, use the ← → buttons on any card to move it, or set "Order on the page" in its edit form (lower numbers first).
- **Add a lab:** admin bar → + Lab. Title, folder, a one-line summary, photos (they are compressed automatically), a YouTube link for video, the procedure text (the ☰ Template button inserts the standard sections), and files (PDF is best; it opens inside the site).
- **Publish:** Status = Published. Draft keeps it invisible to students; Scheduled makes it appear at a chosen date and time.
- **Who can open it:** Everyone (public), Login required (any account), Selected student accounts, or Admins only. A lab follows its folder unless you choose one here. **Login required** opens the lab to anyone who is logged in, with any class code or Google account; a visitor who is not logged in does not see it at all (not on the home page, not from a direct link) until they log in. Files attached to a lab are the exception for both locked levels: someone who already has a file's own link can still open that file.
- **Edit text anywhere:** in admin mode, hover any editable text (dashed outline) and click it. Every other label lives in admin bar → Site text.
- **Look and feel:** admin bar → Design.
- **Widgets (camera colorimeter):** in the Builder, the **Widget…** button adds a tool to a lab. The colorimeter shows two squares students drag into place, one on a sheet of white printer paper and one on the sample; the sample's R, G, B are read relative to the paper, so changes in light, exposure or white balance cancel with nothing to set; on Record it writes them as a row into the data table you pick on its card (choose the table, the three columns, and optionally raw-value columns; let that table add rows). It is passive until a student taps Start, shows a calm note on a device without a camera, and students can always type values in by hand. Admin bar → Widgets shows each tool with a live demo and an on/off switch (off = out of the Builder; existing labs keep working). Test a camera lab on a real phone before students use it.
- **Materials list:** admin bar → Materials. "+ List" makes a list; tick the labs it should cover and press "Save and build the list". The site reads each ticked lab's Materials section and shows one list with no repeats: an item that several labs word differently appears once, with the labs it came from and each lab's own wording under it (that is where amounts are). Every time you open the panel it checks the labs again and rebuilds the list only if a Materials section changed, so it costs nothing while nothing changes (a rebuild of a nine-lab list cost about 13 cents on the same Claude key Socratic 1 uses). A ticked lab with no Materials section is named in a note. Copy list and Print give you the list to take away.
- **Share a lab:** open it and click Copy link. Links look like `…/#/lab/lab-3-titration` and never change unless you rename the link name.

## Interactive labs from a PDF

1. Give Claude the PDF and the file `docs/LAB-FORMAT.md`, and say: "Convert this lab to a lab file following LAB-FORMAT.md. Keep the original structure and wording." Save what it returns as a `.md` file.
2. On the site: + Lab → Procedure format → "Lab file with tags" → Import file. The title, summary, tags and minutes fill in from the file's header, and a preview appears under the text box. You can edit the text right there; the preview updates as you type.
3. Pictures: under the text box there is a "Figures in this lab file" area. Drop a picture there and it is placed on its own line just below wherever your cursor is in the text. If Claude left `IMAGE_1`-style placeholders, click the dashed box in the preview to upload the picture straight into that spot. Each figure has Insert and Remove buttons; Remove takes it out of the text and deletes the file.
4. Publish. Students see tables they can type into, answer boxes, notes on each step, photo slots and checklists. Their entries save with them (on two devices at once too: each device sends only what was changed on it, and an open page picks up the other device's work within about 20 seconds; photos appear on the other device when the lab is opened again), and the Download PDF button at the bottom of a lab (or on the Report tab) saves a finished PDF with everything they typed, ready to hand in through Canvas.

## Classes and access codes

For students who should not use an email: admin bar → Classes → New class. Give it a name, a short code such as P3, and the number of seats. Open the class, click Show on a seat to see its code (or "Copy list" for all of them), send each student their code privately, and keep your own list of who got which seat. Students click Log in → Access Code Login and type the code; it works on any number of devices, and everything they type in a lab follows the code. The site never stores their name. In the class page you can give a seat a new code (if one is lost or shared), remove a seat, add a nickname only you see, and at the end of the term "Close class", which keeps all entries but stops logins.

## Giving classes their own labs

Put each course's labs in a folder. Edit the folder, set "Who can open it" to "Selected student accounts", and tick the classes (and any individual Google accounts) that should see it. Everything inside the folder follows it unless a lab sets its own access. Students outside those classes never see the folder at all; visitors who are not logged in see a note that their class's labs appear after logging in. This is how several teachers share the site: one folder per course, one class per section, each folder unlocked for its sections.

## Media rules of thumb

- Photos: JPG or PNG straight from a phone are fine; the site shrinks them. iPhone HEIC photos need "Most Compatible" format in Camera settings.
- Video: upload to YouTube as **Unlisted**, paste the link. Never upload video files to the site.
- Documents: export handouts as PDF so students can read them without downloading. Word/Excel files are offered as downloads.

## Your copy of the labs

`Lab Site Labs` in your Mac's home folder holds every lab in the site's folder structure, updated weekly. To update it right away, run `node scripts/lab-mirror.mjs` in the project folder; `node scripts/lab-mirror.mjs status` shows when it last ran. Changes made there do not reach the site.

## If something goes wrong

- **Site shows "Showing a saved copy…"**: Supabase is unreachable. Students still see public labs. Check status.supabase.com; check the Supabase dashboard for the project's health. Locked labs wait until the connection returns.
- **A change broke the site after a deploy:** in GitHub, revert the last commit (or ask Claude Code to). Pages redeploys in about a minute.
- **Restore content:** Supabase Pro keeps daily backups for 7 days (Database → Backups). The git history of `data/snapshot.json` also holds every hourly version of the public content.
- **Forgot the admin password:** Supabase dashboard → Authentication → Users → send a reset email.

## Monthly five-minute check

Supabase dashboard → Reports: storage used, egress, API errors. GitHub → Actions: the snapshot workflow ran recently. UptimeRobot: all monitors green.
