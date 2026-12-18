# Gracious Marketing site assistant

A branded chat and voice assistant for the Gracious Marketing websites. **One repository, one deployment per website:**

| Website | Vercel project | `SITE_ID` | Profile |
|---|---|---|---|
| checkoutchamp.graciousmarketing.com | e.g. `gm-assistant-checkoutchamp` | `checkoutchamp` | `sites/checkoutchamp.ts` |
| sales.graciousmarketing.com | e.g. `gm-assistant-sales` | `sales` | `sales.ts` in `sites/` |

Both share the same code and the same brand: navy `#111B27`, orange `#F36B18`, the Inter font, and a gradient voice screen (see `lib/brand.ts`). Each assistant knows only its own website.

What each assistant does:
- **Answers from its own website.** It reads its own site (sitemap or links, that host only) once a day and on demand.
- **Answers from the team's training.** FAQs, instructions and knowledge articles are managed at `/admin`, with drafts, publishing, a test chat and a test suite. Any entry can be filled from an uploaded file (PDF, Word .docx, PowerPoint .pptx, text, CSV, HTML or JSON, up to 25 MB): the browser reads the text out of the file and only that text is saved (up to 100,000 characters per entry); the file itself is not stored. Scanned PDFs and images have no text to read. The **Name & greeting** tab sets the assistant's name (the chat header's title, also used by the assistant as its own name), the company name under it, and the greeting, with bold, italic, underline, lists and links; changes reach the website within about 30 seconds.
- **Turns interested visitors into leads.** The built-in contact form sends the lead by email (Resend) and/or to a webhook (CRM, Zapier, Make).
- **Has a voice mode, free by default.** The visitor's browser listens and speaks; Azure or ElevenLabs voices are optional.

```
sites/                  one profile per website: URL, description, wording, starter FAQs and tests
  checkoutchamp.ts
  sales.ts
lib/brand.ts            the shared Gracious Marketing look (change it once, both sites follow)
lib/site.ts             SITE_ID -> the one site this deployment serves; every stored key is prefixed with it
lib/crawler.ts          reads the site's own pages (its host only)
lib/training.ts         FAQs / instructions / knowledge with drafts, tests, history, backups
lib/knowledge.ts        what the assistant gets for a turn: team instructions + FAQs + knowledge + website pages
lib/prompt.ts           the built-in instructions (the same for every site)
lib/evaluate.ts         test checks and test runs
app/admin/              the training page (/admin)
app/api/admin/          training, test chat and test-run APIs (ADMIN_TOKEN)
app/api/knowledge       website crawl status / re-read (ADMIN_TOKEN; Vercel Cron daily)
app/api/widget/[key]/   the widget's public API: config, turn (chat + voice), speak, lead, event
public/voice-widget.js  the widget (layout unchanged; adds the gradient voice screen)
public/brand/gm-round.*   round logo: widget header, chat button, voice screen (WIDGET_LOGO_URL overrides it)
public/brand/gm-logo.png  full logo: admin page and status page
scripts/eval.ts         run a deployment's tests from the command line
test/                   npm test: isolation, training and chat/voice tests (everything external mocked)
```

## How the two assistants stay separate

| Layer | What keeps them apart |
|---|---|
| Deployment | Two Vercel projects. Each has its own secrets, admin token, widget key and Redis database. |
| Site selection | `SITE_ID` picks one profile. If it is missing or unknown, the assistant refuses to start, so it never falls back to another site. |
| Stored data | Every key is `site:<SITE_ID>:...`, and every stored document records its site. A document naming another site is refused, even on a shared database. |
| Website reading | Only the site's own host is fetched. Links, sitemap entries and redirects to any other host (including the other Gracious Marketing site) are dropped. |
| Embedding | The widget only answers on its own site's domain (plus anything you add in `ALLOWED_DOMAINS`). |
| Admin | Each deployment's `/admin` only shows and changes its own site. A backup from one site cannot be imported into the other. |
| Tests | `test/isolation.test.ts` puts a unique marker on each site and proves neither assistant ever sees the other's. |

## Set up (once per website, about 20 minutes each)

1. **Vercel → Add New → Project →** import this repository. Name it after the site (e.g. `gm-assistant-checkoutchamp`).
2. **Storage → Create → Upstash Redis** (free) → connect it to this project. Use a separate database for each site.
3. **Settings → Environment Variables:** copy `.env.example` and fill in, at least:
   - `SITE_ID` = `checkoutchamp` or `sales`
   - `ANTHROPIC_API_KEY`
   - `WIDGET_KEY`: for example `pk_checkoutchamp_` followed by 10 random letters
   - `WIDGET_SIGNING_SECRET`: from `openssl rand -hex 32`
   - `ADMIN_TOKEN`: from `openssl rand -hex 24`
   - `CRON_SECRET`: from `openssl rand -hex 16` (lets the daily cron re-read the website)
   - where leads go: `RESEND_API_KEY` + `LEAD_EMAIL_TO` + `LEAD_EMAIL_FROM`, and/or `LEAD_WEBHOOK_URL`
4. **Deploy.** Then open `https://<project>.vercel.app/admin`, sign in with `ADMIN_TOKEN`, go to **Website content**, and select **Read the website now**.
5. **Add the widget to the website**, just before `</body>` on every page (WordPress: a header/footer plugin, or the theme's footer):
   ```html
   <script src="https://<project>.vercel.app/voice-widget.js" data-key="<WIDGET_KEY>" async></script>
   ```
6. Repeat for the other website with its own values.

Check a deployment at any time:
```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<project>.vercel.app/api/health
```

**Vercel Hobby (free) plan.** Everything fits: functions are capped at 60 seconds, the website crawl stops itself at 40 seconds (`CRAWL_BUDGET_SECONDS`), tests run one per request, and the website is re-read daily by Vercel Cron.

## Training an assistant (`/admin`)

- **Knowledge.** Add, edit, publish or unpublish entries:
  - **FAQ:** a question and the exact answer to give. FAQs are preferred over everything else.
  - **Instruction:** a rule, such as tone, how to handle pricing, or when to offer a call. Instructions are followed, never quoted.
  - **Knowledge:** facts the website doesn't say clearly, such as process, platforms or service details.

  New entries and edits are **drafts**. Visitors keep getting the published version until you select **Publish** (or **Publish all drafts**).
- **Test chat.** Talk to the assistant **with drafts** (to check changes before publishing) or **published only** (exactly what visitors get). It shows when the contact form would appear.
- **Tests.** Each test is a visitor question, with phrases the reply must include (`a | b` = either), phrases it must not include, and whether the contact form must appear. Run one test or all of them, with drafts or published.
- **Website content.** Shows when the website was last read, which pages, and the exact text. Select **Read the website now** after changing the site. If a page is built with JavaScript and shows little text, add its key facts as Knowledge.

- **Install on website.** Shows the exact script to paste on the site (plain HTML/WordPress, or Next.js), with a Copy button. **Generate new script** makes a new key (stored in Redis, replacing `WIDGET_KEY`); choose how long the old script keeps working (none, 1, 7 or 30 days) so the website isn't left without the assistant while you update it.

### Keeping the website knowledge current, and AI costs low

- **Reading the website never uses AI credits.** It is plain page downloads.
- **Change-driven:** every 30 minutes while people use the assistant (`KNOWLEDGE_CHECK_MINUTES`), a quick check reads only the sitemap (its page list and "last modified" dates) and the homepage. The whole site is read again only if something changed. A full re-read also runs once a day as a safety net, and **Check for changes** / **Read the website now** on the admin page do it on demand.
- **Instant updates (optional):** have the website call `POST https://<project>.vercel.app/api/knowledge` with the header `Authorization: Bearer <CRON_SECRET>` when a page is published (for example a WordPress webhook plugin). Use `?check=1` to re-read only if something changed.
- **Prompt caching:** the website text and FAQs are sent as one fixed block that is cached by the model, so each repeat question pays about a tenth of the price for it. Because the text only changes when the website changes, the cache stays valid between updates. Chat and voice share the same cached block.
- **History & backup.** Shows the last 60 changes with **Restore previous**, plus download and import of a backup (JSON).

A good routine: change a draft → test it in the chat → **Run all tests** with drafts → publish.

From the command line or CI, once per site:
```bash
ADMIN_TOKEN=... npm run eval -- --url https://<project>.vercel.app --mode live
```

## Changing things

- **Brand (both sites):** `lib/brand.ts`, then push. Both projects redeploy.
- **One site's wording, description or starter content:** `sites/<id>.ts`. Starter FAQs and tests are only loaded when the site has no saved training yet; after that, use `/admin`.
- **The built-in rules every assistant follows:** `lib/prompt.ts`.
- **A third website:** add `sites/<new-id>.ts`, list it in `sites/index.ts`, then create a new Vercel project with `SITE_ID=<new-id>`.
- **One deployment's look only:** set the matching `WIDGET_*` variable (see `.env.example`).

## Development

```bash
npm install
npm test          # isolation, training, chat and voice tests
npm run typecheck
SITE_ID=checkoutchamp ADMIN_TOKEN=$(openssl rand -hex 24) WIDGET_KEY=pk_local_test_1234 WIDGET_SIGNING_SECRET=$(openssl rand -hex 32) ANTHROPIC_API_KEY=... npm run dev
```
Without Redis, training is kept in memory locally. On Vercel, saving is refused until Redis is connected, so nothing is silently lost.
